import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";

import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";

import { SESSION_COOKIE } from "../auth/session.js";
import type { Config } from "../config.js";
import type { Database } from "../db/client.js";
import { AppError } from "../http/errors.js";
import { recordWsConnection } from "../metrics.js";
import { resolveSession, type AuthContext } from "../http/middleware.js";
import { toMessageView } from "../http/serializers.js";
import { touchDevice, touchUserLastSeen } from "../services/accounts.js";
import { isParticipant, requireDirectCallPeer } from "../services/conversations.js";
import {
  finishCallLog,
  getCallLogTarget,
  markCallAnswered,
  startCallLog,
} from "../services/calls.js";
import { sendEncryptedMessage } from "../services/messageFlow.js";
import {
  hasNativePushToken,
  sendCallStateFcm,
  sendIncomingCallFcm,
} from "../services/nativePush.js";
import {
  hasWebPushSubscription,
  sendCallDismissedWebPushes,
  sendIncomingCallWebPushes,
  sendMissedCallPushes,
} from "../services/push.js";
import { defaultPresence, type PresenceRegistry } from "./presence.js";
import {
  WS_PATH,
  type CallServerFrame,
  type ClientFrame,
  type ServerFrame,
} from "../types/protocol.js";
import type { MessageBus } from "./bus.js";
import { ChatHub, type ChatConnection } from "./hub.js";

const HEARTBEAT_INTERVAL_MS = 30_000;
const FRAME_WINDOW_MS = 10_000;
const MAX_FRAMES_PER_WINDOW = 120;
const conversationId = z.string().uuid();
const envelopeKey = z.object({
  deviceId: z.string().uuid(),
  ephemeralPublicKey: z.string().min(1).optional(),
  ratchetPublicKey: z.string().min(1).optional(),
  previousChainLength: z.number().int().min(0).optional(),
  messageNumber: z.number().int().min(0).optional(),
  senderIdentityPublicKey: z.string().min(1).optional(),
  signedPreKeyId: z.string().uuid().optional(),
  oneTimePreKeyId: z.string().uuid().optional(),
  wrappedKey: z.string().min(1),
  wrapNonce: z.string().min(1),
  distributionCiphertext: z.string().min(1).optional(),
  distributionNonce: z.string().min(1).optional(),
  distribution: z
    .object({ ciphertext: z.string().min(1), nonce: z.string().min(1) })
    .optional(),
  version: z.number().int().optional(),
});

const clientFrameSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("subscribe"), conversationIds: z.array(conversationId).max(200) }),
  z.object({ type: z.literal("unsubscribe"), conversationIds: z.array(conversationId).max(200) }),
  z.object({
    type: z.literal("message.send"),
    conversationId,
    clientMessageId: z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/),
    kind: z.enum(["text", "reaction", "edit"]).default("text"),
    viewOnce: z.boolean().default(false),
    targetMessageId: z.string().uuid().optional(),
    ciphertext: z.string().min(1),
    nonce: z.string().min(1),
    signature: z.string().min(1),
    keys: z.array(envelopeKey).max(200),
    senderKeyId: z.string().uuid().optional(),
    senderKeyIteration: z.number().int().min(0).optional(),
  }),
  z.object({
    type: z.literal("typing"),
    conversationId,
    state: z.enum(["start", "stop"]),
  }),
  // 1:1 음성 통화 시그널링. SDP/ICE 는 서버가 해석하지 않고 그대로 중계한다.
  z.object({
    type: z.literal("call.invite"),
    conversationId,
    callId: z.string().uuid(),
    toDeviceId: z.string().uuid().optional(),
    media: z.enum(["audio", "video"]).default("audio"),
  }),
  z.object({
    type: z.literal("call.accept"),
    conversationId,
    callId: z.string().uuid(),
    toDeviceId: z.string().uuid().optional(),
    media: z.enum(["audio", "video"]).default("audio"),
  }),
  z.object({
    type: z.literal("call.decline"),
    conversationId,
    callId: z.string().uuid(),
    toDeviceId: z.string().uuid().optional(),
    reason: z.enum(["declined", "busy", "unsupported"]).optional(),
  }),
  z.object({
    type: z.literal("call.cancel"),
    conversationId,
    callId: z.string().uuid(),
    toDeviceId: z.string().uuid().optional(),
  }),
  z.object({
    type: z.literal("call.end"),
    conversationId,
    callId: z.string().uuid(),
    toDeviceId: z.string().uuid().optional(),
    reason: z.enum(["hangup", "failed", "timeout"]).optional(),
  }),
  z.object({
    type: z.literal("call.signal"),
    conversationId,
    callId: z.string().uuid(),
    toDeviceId: z.string().uuid().optional(),
    signal: z
      .object({
        description: z
          .object({
            type: z.enum(["offer", "answer", "pranswer", "rollback"]),
            sdp: z.string().min(1).max(64_000),
          })
          .optional(),
        candidate: z
          .object({
            candidate: z.string().min(1).max(2_000),
            sdpMid: z.string().max(64).nullish(),
            sdpMLineIndex: z.number().int().min(0).max(65_535).nullish(),
            usernameFragment: z.string().max(256).nullish(),
          })
          .optional(),
      })
      .refine((value) => Boolean(value.description || value.candidate), {
        message: "signal must include description or candidate",
      }),
  }),
  z.object({
    type: z.literal("call.screen"),
    conversationId,
    callId: z.string().uuid(),
    toDeviceId: z.string().uuid().optional(),
    sharing: z.boolean(),
  }),
  z.object({ type: z.literal("ping") }),
]);

export interface RealtimeOptions {
  server: Server;
  db: Database;
  config: Config;
  bus: MessageBus;
  /** 온라인 기기 조회 레지스트리(기본: 프로세스 공용). */
  presence?: PresenceRegistry;
}

export interface RealtimeHandle {
  hub: ChatHub;
  close: () => Promise<void>;
}

function rejectUpgrade(socket: Duplex, status: number, reason: string): void {
  if (socket.destroyed) return;
  socket.write(
    `HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
  );
  socket.destroy();
}

function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator === -1) continue;
    if (part.slice(0, separator).trim() !== name) continue;
    const value = part.slice(separator + 1).trim();
    if (!value) return null;
    try {
      return decodeURIComponent(value);
    } catch {
      return null;
    }
  }
  return null;
}

function originAllowed(req: IncomingMessage, config: Config): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  if (config.corsOrigins.includes(origin)) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

/**
 * 오프라인 네이티브 기기용 통화 푸시 스로틀(인스턴스 로컬).
 * 발신자가 벨 동안 5초마다 같은 callId 로 초대를 재전송하므로 10초에 한 번만 보낸다.
 */
const nativeCallPushSentAt = new Map<string, number>();
function shouldSendNativeCallPush(callId: string): boolean {
  const now = Date.now();
  const last = nativeCallPushSentAt.get(callId) ?? 0;
  if (now - last < 10_000) return false;
  nativeCallPushSentAt.set(callId, now);
  if (nativeCallPushSentAt.size > 500) {
    for (const [key, at] of nativeCallPushSentAt) {
      if (now - at > 120_000) nativeCallPushSentAt.delete(key);
    }
  }
  return true;
}

export function createRealtime(options: RealtimeOptions): RealtimeHandle {
  const { server, db, config, bus } = options;
  const presence = options.presence ?? defaultPresence;
  const hub = new ChatHub();
  presence.setHub(hub);
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: Math.ceil(config.maxCiphertextBytes * 2) + 64 * 1024,
  });

  const alive = new Map<WebSocket, boolean>();
  const frameLog = new Map<WebSocket, number[]>();

  const unsubscribeBus = bus.subscribe((event) => {
    if (event.type === "call.relay") {
      // 벨(초대)은 **사용자 단위**(상대 사용자의 모든 기기), 통화 구간(수락 후 SDP/ICE)은 **기기 단위**로 라우팅한다.
      // - invite: 상대 사용자의 모든 기기(내 기기에는 보내지 않는다)
      // - cancel: 상대 사용자의 모든 기기(아직 아무 기기도 받지 않았다)
      // - accepted/declined/ended: 대상 기기(toDeviceId, 없으면 상대 전 기기) + 내 다른 기기(다른 기기 벨 정지)
      // - signal/screen: 대상 기기만(없으면 상대 전 기기) — SDP/ICE 가 내 다른 기기로 퍼지지 않게 한다
      const peerUserIds = event.participantUserIds.filter(
        (userId) => userId !== event.fromUserId,
      );
      const peerConnections = [...hub.connectionsForUsers(peerUserIds)];
      const targets = event.toDeviceId
        ? peerConnections.filter((connection) => connection.deviceId === event.toDeviceId)
        : peerConnections;
      const frameType = event.frame.type;
      const includeOwnOtherDevices =
        frameType === "call.accepted" ||
        frameType === "call.declined" ||
        frameType === "call.ended";

      for (const connection of targets) hub.send(connection.socket, event.frame);
      if (includeOwnOtherDevices) {
        for (const connection of hub.connectionsForUsers([event.fromUserId])) {
          if (connection.deviceId === event.fromDeviceId) continue;
          hub.send(connection.socket, event.frame);
        }
      }
      return;
    }
    if (event.type === "message.deleted") {
      for (const connection of hub.connectionsForUsers(event.participantUserIds)) {
        hub.send(connection.socket, {
          type: "message.deleted",
          conversationId: event.conversationId,
          messageIds: event.messageIds,
        });
      }
      return;
    }
    if (event.type === "message.hidden") {
      // 나에게만 삭제: 해당 사용자의 연결된 기기에만 로컬 제거를 알린다.
      for (const connection of hub.connectionsForUsers([event.userId])) {
        hub.send(connection.socket, {
          type: "message.deleted",
          conversationId: event.conversationId,
          messageIds: event.messageIds,
        });
      }
      return;
    }
    if (event.type === "history.sync") {
      // 내 기기끼리 이력 공유 요청: 요청 기기를 뺀 내 기기에만 알린다(키는 전달하지 않는다).
      for (const connection of hub.connectionsForUsers([event.userId])) {
        if (connection.deviceId === event.excludeDeviceId) continue;
        hub.send(connection.socket, {
          type: "history.sync",
          conversationId: event.conversationId,
        });
      }
      return;
    }
    if (event.type === "message.keys.shared") {
      // 이력 봉투 추가 알림: 내 기기들이 메시지를 다시 받아 새 봉투로 복호화한다.
      for (const connection of hub.connectionsForUsers([event.userId])) {
        if (connection.deviceId === event.excludeDeviceId) continue;
        hub.send(connection.socket, {
          type: "message.keys.shared",
          conversationId: event.conversationId,
          messageIds: event.messageIds,
        });
      }
      return;
    }
    // 구독하지 않은 참여자 연결에도 전달해 대화 목록이 즉시 갱신되게 한다.
    for (const connection of hub.connectionsForUsers(event.participantUserIds)) {
      // sender-key 메시지는 발신 기기에 봉투가 없으므로 REST 응답으로만 표시한다.
      if (
        event.message.senderKeyId &&
        connection.deviceId === event.message.senderDeviceId
      ) {
        continue;
      }
      const key = event.keys.find(
        (candidate) => candidate.recipientDeviceId === connection.deviceId,
      );
      if (!key && !event.message.senderKeyId) continue;
      hub.send(connection.socket, {
        type: "message.created",
        message: toMessageView(event.message, key ?? null),
      });
    }
  });

  const upgradeHandler = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://localhost");
    } catch {
      rejectUpgrade(socket, 400, "Bad Request");
      return;
    }
    if (url.pathname !== WS_PATH) {
      rejectUpgrade(socket, 404, "Not Found");
      return;
    }
    if (!originAllowed(req, config)) {
      rejectUpgrade(socket, 403, "Forbidden");
      return;
    }

    const token = readCookie(req.headers.cookie, SESSION_COOKIE);
    if (!token) {
      rejectUpgrade(socket, 401, "Unauthorized");
      return;
    }

    resolveSession(db, token)
      .then((auth) => {
        if (socket.destroyed) return;
        if (!auth) {
          rejectUpgrade(socket, 401, "Unauthorized");
          return;
        }
        wss.handleUpgrade(req, socket, head, (ws) => {
          onConnection(ws, auth);
        });
      })
      .catch(() => rejectUpgrade(socket, 401, "Unauthorized"));
  };
  server.on("upgrade", upgradeHandler);

  const heartbeat = setInterval(() => {
    for (const [socket, isAlive] of alive) {
      if (!isAlive) {
        socket.terminate();
        alive.delete(socket);
        frameLog.delete(socket);
        continue;
      }
      alive.set(socket, false);
      try {
        socket.ping();
      } catch {
        socket.terminate();
      }
    }
  }, HEARTBEAT_INTERVAL_MS);
  heartbeat.unref();

  function onConnection(socket: WebSocket, auth: AuthContext): void {
    const connection = hub.add(socket, auth.userId, auth.username, auth.deviceId);
    alive.set(socket, true);
    frameLog.set(socket, []);
    recordWsConnection(1);
    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      hub.remove(socket);
      alive.delete(socket);
      frameLog.delete(socket);
      recordWsConnection(-1);
      // 연결이 끊긴 시각도 "마지막 접속"으로 남긴다(60초 스로틀).
      void touchUserLastSeen(db, auth.userId).catch(() => undefined);
    };

    hub.send(socket, { type: "ready", userId: auth.userId, deviceId: auth.deviceId });
    void touchDevice(db, auth.deviceId).catch(() => undefined);
    // 마지막 접속 시각(옵트인 공개). 60초 스로틀은 서비스에서 처리한다.
    void touchUserLastSeen(db, auth.userId).catch(() => undefined);

    socket.on("pong", () => alive.set(socket, true));
    socket.on("message", (data, isBinary) => {
      if (isBinary) {
        hub.send(socket, {
          type: "error",
          code: "INVALID_FRAME",
          message: "Binary frames are not supported",
        });
        return;
      }
      void handleMessage(connection, data.toString());
    });
    socket.on("close", cleanup);
    socket.on("error", cleanup);
  }

  function sendError(
    socket: WebSocket,
    code: string,
    message: string,
    clientMessageId?: string,
  ): void {
    const frame: ServerFrame = clientMessageId
      ? { type: "error", code, message, clientMessageId }
      : { type: "error", code, message };
    hub.send(socket, frame);
  }

  async function handleMessage(connection: ChatConnection, raw: string): Promise<void> {
    const socket = connection.socket;
    const now = Date.now();
    const recent = (frameLog.get(socket) ?? []).filter((stamp) => now - stamp < FRAME_WINDOW_MS);
    recent.push(now);
    frameLog.set(socket, recent);
    if (recent.length > MAX_FRAMES_PER_WINDOW) {
      sendError(socket, "RATE_LIMITED", "Too many frames");
      socket.close(4429, "Rate limit exceeded");
      return;
    }

    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      sendError(socket, "INVALID_JSON", "Frame must be valid JSON");
      return;
    }

    const parsed = clientFrameSchema.safeParse(payload);
    if (!parsed.success) {
      sendError(socket, "INVALID_FRAME", "Frame does not match the protocol");
      return;
    }
    const frame: ClientFrame = parsed.data;

    try {
      switch (frame.type) {
        case "ping": {
          hub.send(socket, { type: "pong", at: new Date().toISOString() });
          return;
        }
        case "subscribe": {
          const allowed: string[] = [];
          for (const id of frame.conversationIds) {
            if (await isParticipant(db, { conversationId: id, userId: connection.userId })) {
              allowed.push(id);
            }
          }
          const joined = hub.subscribe(connection, allowed);
          // 새로 구독한 연결에는 이미 온라인인 참여자의 presence 를 스냅샷으로 보낸다.
          // (이벤트만 보내면 늦게 접속한 쪽은 상대를 계속 오프라인으로 본다.)
          for (const id of joined) {
            for (const userId of hub.onlineUserIds(id)) {
              if (userId === connection.userId) continue;
              hub.send(socket, {
                type: "presence",
                conversationId: id,
                userId,
                state: "online",
              });
            }
          }
          hub.send(socket, { type: "subscribed", conversationIds: joined });
          return;
        }
        case "unsubscribe": {
          const left = hub.unsubscribe(connection, frame.conversationIds);
          hub.send(socket, { type: "unsubscribed", conversationIds: left });
          return;
        }
        case "typing": {
          if (!(await isParticipant(db, {
            conversationId: frame.conversationId,
            userId: connection.userId,
          }))) {
            throw AppError.notFound("CONVERSATION_NOT_FOUND", "Conversation not found");
          }
          hub.broadcast(
            frame.conversationId,
            {
              type: "typing",
              conversationId: frame.conversationId,
              userId: connection.userId,
              state: frame.state,
            },
            socket,
          );
          return;
        }
        case "message.send": {
          const result = await sendEncryptedMessage(db, config, {
            conversationId: frame.conversationId,
            senderUserId: connection.userId,
            senderDeviceId: connection.deviceId,
            payload: frame,
            kind: frame.kind ?? "text",
            viewOnce: frame.viewOnce,
            targetMessageId: frame.targetMessageId,
          });
          hub.send(socket, {
            type: "message.ack",
            clientMessageId: frame.clientMessageId,
            message: result.message,
          });
          if (result.created) bus.publish(result.event);
          return;
        }
        case "call.invite":
        case "call.accept":
        case "call.decline":
        case "call.cancel":
        case "call.end":
        case "call.signal":
        case "call.screen": {
          if (!config.calls.enabled) {
            throw AppError.forbidden("Voice calls are disabled");
          }
          const { participantUserIds, peerUserId } = await requireDirectCallPeer(db, {
            conversationId: frame.conversationId,
            userId: connection.userId,
          });
          // 대상 기기를 지정한 초대는 **온라인** 이거나 **푸시(FCM/Web Push)로 깨울 수 있는** 기기에만 보낸다.
          // 셋 다 아니면(오프라인 + 푸시 불가) 발신 자체를 거부한다.
          let inviteTargetOffline = false;
          if (frame.type === "call.invite" && frame.toDeviceId) {
            if (!presence.isDeviceOnline(peerUserId, frame.toDeviceId)) {
              const reachable =
                (await hasNativePushToken(db, {
                  userId: peerUserId,
                  deviceId: frame.toDeviceId,
                })) ||
                (await hasWebPushSubscription(db, {
                  userId: peerUserId,
                  deviceId: frame.toDeviceId,
                }));
              if (!reachable) {
                sendError(socket, "CALL_TARGET_OFFLINE", "The selected device is offline");
                return;
              }
              inviteTargetOffline = true;
            }
          }
          const base = {
            conversationId: frame.conversationId,
            callId: frame.callId,
            fromUserId: connection.userId,
            fromDeviceId: connection.deviceId,
          };
          let relayed: CallServerFrame;
          switch (frame.type) {
            case "call.invite":
              relayed = {
                type: "call.invite",
                ...base,
                fromUsername: connection.username,
                media: frame.media,
                createdAt: new Date().toISOString(),
              };
              break;
            case "call.accept":
              relayed = { type: "call.accepted", ...base, media: frame.media };
              break;
            case "call.decline":
              relayed = { type: "call.declined", ...base, reason: frame.reason ?? "declined" };
              break;
            case "call.cancel":
              relayed = { type: "call.cancelled", ...base };
              break;
            case "call.end":
              relayed = { type: "call.ended", ...base, reason: frame.reason ?? "hangup" };
              break;
            case "call.screen":
              relayed = { type: "call.screen", ...base, sharing: frame.sharing };
              break;
            default:
              relayed = { type: "call.signal", ...base, signal: frame.signal };
              break;
          }
          bus.publish({
            type: "call.relay",
            conversationId: frame.conversationId,
            participantUserIds,
            fromUserId: connection.userId,
            fromDeviceId: connection.deviceId,
            ...(frame.toDeviceId ? { toDeviceId: frame.toDeviceId } : {}),
            frame: relayed,
          });
          // 통화 기록(메타데이터만). 실패해도 시그널링은 계속 진행한다.
          if (frame.type === "call.invite") {
            void startCallLog(db, {
              callId: frame.callId,
              conversationId: frame.conversationId,
              callerUserId: connection.userId,
              calleeUserId: peerUserId,
              media: frame.media,
              calleeDeviceId: frame.toDeviceId ?? null,
            }).catch(() => undefined);
            // 오프라인 대상 기기는 푸시로 깨워 수신 알림을 띄운다(네이티브 FCM + 브라우저 Web Push, 10초 스로틀).
            if (
              frame.toDeviceId &&
              inviteTargetOffline &&
              shouldSendNativeCallPush(frame.callId)
            ) {
              const target = {
                calleeUserId: peerUserId,
                deviceId: frame.toDeviceId,
                conversationId: frame.conversationId,
                callId: frame.callId,
                media: frame.media,
                callerName: connection.username,
              };
              void Promise.allSettled([
                sendIncomingCallFcm(db, config, target),
                sendIncomingCallWebPushes(db, config, target),
              ]);
            }
          } else if (frame.type === "call.accept") {
            void markCallAnswered(db, { callId: frame.callId }).catch(() => undefined);
            // 오프라인 대상 기기가 있으면 "다른 기기에서 받음"으로 알림을 정리한다.
            void getCallLogTarget(db, frame.callId)
              .then((target) => {
                if (!target?.calleeDeviceId) return;
                if (presence.isDeviceOnline(target.calleeUserId, target.calleeDeviceId)) return;
                return Promise.allSettled([
                  sendCallStateFcm(db, config, {
                    userId: target.calleeUserId,
                    deviceId: target.calleeDeviceId,
                    kind: "ended",
                    reason: "answered",
                    conversationId: frame.conversationId,
                    callId: frame.callId,
                    media: target.media,
                  }),
                  sendCallDismissedWebPushes(db, config, {
                    calleeUserId: target.calleeUserId,
                    deviceId: target.calleeDeviceId,
                    conversationId: frame.conversationId,
                    callId: frame.callId,
                    media: target.media,
                    reason: "answered",
                  }),
                ]).then(() => undefined);
              })
              .catch(() => undefined);
          } else if (frame.type === "call.decline" || frame.type === "call.cancel" || frame.type === "call.end") {
            void finishCallLog(db, {
              callId: frame.callId,
              event:
                frame.type === "call.decline"
                  ? "decline"
                  : frame.type === "call.cancel"
                    ? "cancel"
                    : "end",
              userId: connection.userId,
              reason: "reason" in frame ? frame.reason : undefined,
            })
              .then((finished) => {
                if (!finished) return;
                const onlineCalleeDevices = [
                  ...hub.connectionsForUsers([finished.calleeUserId]),
                ].map((online) => online.deviceId);
                const tasks: Array<Promise<void>> = [];
                // 응답 전에 끝난 통화만 수신자에게 부재중 알림을 보낸다(거절·완료는 제외).
                if (finished.status === "missed") {
                  tasks.push(
                    sendMissedCallPushes(db, config, {
                      calleeUserId: finished.calleeUserId,
                      conversationId: frame.conversationId,
                      callId: frame.callId,
                      media: finished.media,
                      onlineDeviceIds: onlineCalleeDevices,
                    }),
                  );
                }
                // 네이티브로 깨운 대상 기기가 오프라인이면 상태 알림(부재중/종료)을 보낸다.
                if (
                  finished.calleeDeviceId &&
                  !onlineCalleeDevices.includes(finished.calleeDeviceId)
                ) {
                  tasks.push(
                    sendCallStateFcm(db, config, {
                      userId: finished.calleeUserId,
                      deviceId: finished.calleeDeviceId,
                      kind: finished.status === "missed" ? "missed" : "ended",
                      ...(frame.type === "call.decline" ? { reason: "declined" as const } : {}),
                      conversationId: frame.conversationId,
                      callId: frame.callId,
                      media: finished.media,
                    }),
                  );
                  // 브라우저(Web Push)로 깨운 대상: 부재중은 위 sendMissedCallPushes 가 같은 tag 로 교체하고,
                  // 거절·종료는 수신 알림을 조용히 교체한다.
                  if (finished.status !== "missed") {
                    tasks.push(
                      sendCallDismissedWebPushes(db, config, {
                        calleeUserId: finished.calleeUserId,
                        deviceId: finished.calleeDeviceId,
                        conversationId: frame.conversationId,
                        callId: frame.callId,
                        media: finished.media,
                        reason: "ended",
                      }),
                    );
                  }
                }
                return Promise.all(tasks).then(() => undefined);
              })
              .catch(() => undefined);
          }
          return;
        }
      }
    } catch (error) {
      if (error instanceof AppError) {
        sendError(
          socket,
          error.code,
          error.message,
          frame.type === "message.send" ? frame.clientMessageId : undefined,
        );
        return;
      }
      console.error(
        JSON.stringify({
          level: "error",
          event: "ws_frame_failed",
          message: error instanceof Error ? error.message : String(error),
        }),
      );
      sendError(socket, "INTERNAL_ERROR", "Internal server error");
    }
  }

  async function close(): Promise<void> {
    clearInterval(heartbeat);
    unsubscribeBus();
    server.off("upgrade", upgradeHandler);
    presence.clearHub(hub);
    hub.closeAll();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
  }

  return { hub, close };
}
