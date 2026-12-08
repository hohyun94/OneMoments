import { useQueryClient, type InfiniteData } from "@tanstack/react-query";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import type { MessagePage, MessageView, ServerFrame } from "./types.ts";
import { deleteDecryptedMessageCache } from "./components/MessageBubble.tsx";
import { shareConversationHistory } from "./lib/historyShare.ts";
import { removeIndexedMessages } from "./lib/search.ts";
import { useSession } from "./session.tsx";

type MessagePages = InfiniteData<MessagePage>;

export type RealtimeStatus = "connecting" | "open" | "closed";

interface RealtimeContextValue {
  status: RealtimeStatus;
  sendTyping: (conversationId: string, state: "start" | "stop") => void;
  typingUsers: (conversationId: string) => string[];
  onlineUsers: (conversationId: string) => string[];
  /** 서버로 임의 프레임을 보낸다(통화 시그널링용). 연결이 없으면 조용히 무시한다. */
  sendFrame: (frame: Record<string, unknown>) => boolean;
  /** 서버에서 온 모든 프레임을 구독한다(통화 시그널링용). 해제 함수를 돌려준다. */
  subscribeFrames: (listener: (frame: ServerFrame) => void) => () => void;
}

const RealtimeContext = createContext<RealtimeContextValue | null>(null);

export function RealtimeProvider({
  enabled,
  conversationIds,
  children,
}: {
  enabled: boolean;
  conversationIds: string[];
  children: ReactNode;
}) {
  const queryClient = useQueryClient();
  const { identity, historySharingEnabled } = useSession();
  const socketRef = useRef<WebSocket | null>(null);
  const conversationIdsRef = useRef(conversationIds);
  conversationIdsRef.current = conversationIds;

  // 소켓 이벤트 핸들러는 오래 살아 있으므로 최신 값을 ref 로 읽는다.
  const identityRef = useRef(identity);
  identityRef.current = identity;
  const sharingEnabledRef = useRef(historySharingEnabled);
  sharingEnabledRef.current = historySharingEnabled;
  const historySyncRef = useRef(new Map<string, number>());

  const [status, setStatus] = useState<RealtimeStatus>(enabled ? "connecting" : "closed");
  const [revision, setRevision] = useState(0);

  const typingRef = useRef(new Map<string, Set<string>>());
  const typingTimersRef = useRef(new Map<string, number>());
  const onlineRef = useRef(new Map<string, Set<string>>());
  const frameListenersRef = useRef(new Set<(frame: ServerFrame) => void>());

  const subscriptionKey = useMemo(
    () => [...conversationIds].sort().join(","),
    [conversationIds],
  );

  useEffect(() => {
    if (!enabled) {
      setStatus("closed");
      return;
    }

    let disposed = false;
    let socket: WebSocket | null = null;
    let retry = 0;
    let timer: number | undefined;

    const bump = () => setRevision((value) => value + 1);

    const addMessage = (message: MessageView) => {
      queryClient.setQueryData<MessagePages>(
        ["messages", message.conversationId],
        (data) => {
          if (!data) return data;
          const exists = data.pages.some((page) =>
            page.messages.some((item) => item.id === message.id),
          );
          if (exists) return data;
          const first = data.pages[0];
          if (!first) return data;
          const pages = [...data.pages];
          pages[0] = { ...first, messages: [message, ...first.messages] };
          return { ...data, pages };
        },
      );
      void queryClient.invalidateQueries({ queryKey: ["conversations"] });
    };

    const shareHistoryFromOtherDevice = (conversationId: string) => {
      const current = identityRef.current;
      if (!current || !sharingEnabledRef.current) return;
      // 같은 대화에 대한 중복 요청을 10초에 한 번으로 제한한다.
      const now = Date.now();
      const last = historySyncRef.current.get(conversationId) ?? 0;
      if (now - last < 10_000) return;
      historySyncRef.current.set(conversationId, now);
      void shareConversationHistory({
        identity: current,
        conversationId,
      }).catch(() => undefined);
    };

    const handleFrame = (frame: ServerFrame) => {
      // 통화 등 다른 기능이 같은 프레임 스트림을 구독할 수 있게 먼저 전달한다.
      for (const listener of frameListenersRef.current) {
        try {
          listener(frame);
        } catch {
          // 구독자 오류가 소켓 처리를 막지 않게 한다.
        }
      }
      switch (frame.type) {
        case "ready": {
          if (socket?.readyState === WebSocket.OPEN) {
            socket.send(
              JSON.stringify({
                type: "subscribe",
                conversationIds: conversationIdsRef.current,
              }),
            );
          }
          break;
        }
        case "message.created": {
          addMessage(frame.message);
          break;
        }
        case "history.sync": {
          // 다른 기기가 이력 키 공유를 요청했다.
          shareHistoryFromOtherDevice(frame.conversationId);
          break;
        }
        case "message.keys.shared": {
          // 다른 기기가 추가한 봉투로 다시 복호화한다.
          for (const messageId of frame.messageIds) {
            deleteDecryptedMessageCache(messageId);
          }
          void queryClient.invalidateQueries({
            queryKey: ["messages", frame.conversationId],
          });
          break;
        }
        case "message.deleted": {
          const removed = new Set(frame.messageIds);
          queryClient.setQueryData<MessagePages>(
            ["messages", frame.conversationId],
            (data) => {
              if (!data) return data;
              const pages = data.pages.map((page) => ({
                ...page,
                messages: page.messages.filter((item) => !removed.has(item.id)),
              }));
              return { ...data, pages };
            },
          );
          for (const messageId of frame.messageIds) {
            deleteDecryptedMessageCache(messageId);
            void removeIndexedMessages([messageId]);
          }
          void queryClient.invalidateQueries({
            queryKey: ["messages", frame.conversationId],
          });
          void queryClient.invalidateQueries({ queryKey: ["conversations"] });
          break;
        }
        case "typing": {
          const users = typingRef.current.get(frame.conversationId) ?? new Set<string>();
          const key = `${frame.conversationId}:${frame.userId}`;
          const existing = typingTimersRef.current.get(key);
          if (existing) window.clearTimeout(existing);

          if (frame.state === "start") {
            users.add(frame.userId);
            const handle = window.setTimeout(() => {
              typingRef.current.get(frame.conversationId)?.delete(frame.userId);
              typingTimersRef.current.delete(key);
              bump();
            }, 5_000);
            typingTimersRef.current.set(key, handle);
          } else {
            users.delete(frame.userId);
          }
          typingRef.current.set(frame.conversationId, users);
          bump();
          break;
        }
        case "presence": {
          const users = onlineRef.current.get(frame.conversationId) ?? new Set<string>();
          if (frame.state === "online") users.add(frame.userId);
          else users.delete(frame.userId);
          onlineRef.current.set(frame.conversationId, users);
          bump();
          break;
        }
        case "error": {
          console.warn(`WS error: ${frame.code}`);
          break;
        }
        default:
          break;
      }
    };

    const connect = () => {
      if (disposed) return;
      setStatus("connecting");
      const protocol = window.location.protocol === "https:" ? "wss" : "ws";
      socket = new WebSocket(`${protocol}://${window.location.host}/ws`);
      socketRef.current = socket;

      socket.onopen = () => {
        if (disposed) {
          socket?.close();
          return;
        }
        retry = 0;
        setStatus("open");
        if (socket?.readyState === WebSocket.OPEN) {
          socket.send(
            JSON.stringify({
              type: "subscribe",
              conversationIds: conversationIdsRef.current,
            }),
          );
        }
        void queryClient.invalidateQueries({ queryKey: ["conversations"] });
        void queryClient.invalidateQueries({ queryKey: ["messages"] });
      };

      socket.onmessage = (event) => {
        try {
          handleFrame(JSON.parse(String(event.data)) as ServerFrame);
        } catch {
          // 잘못된 프레임은 무시한다.
        }
      };

      socket.onclose = () => {
        setStatus("closed");
        if (disposed) return;
        const delay = Math.min(30_000, 1_000 * 2 ** retry);
        retry += 1;
        timer = window.setTimeout(connect, delay);
      };
    };

    connect();

    return () => {
      disposed = true;
      if (timer) window.clearTimeout(timer);
      for (const handle of typingTimersRef.current.values()) window.clearTimeout(handle);
      typingTimersRef.current.clear();
      socket?.close();
      socketRef.current = null;
    };
  }, [enabled, queryClient]);

  useEffect(() => {
    const socket = socketRef.current;
    if (!enabled || socket?.readyState !== WebSocket.OPEN) return;
    socket.send(
      JSON.stringify({ type: "subscribe", conversationIds: conversationIdsRef.current }),
    );
  }, [enabled, subscriptionKey]);

  const sendTyping = (conversationId: string, state: "start" | "stop") => {
    const socket = socketRef.current;
    if (socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: "typing", conversationId, state }));
    }
  };

  const sendFrame = useCallback((frame: Record<string, unknown>): boolean => {
    const socket = socketRef.current;
    if (socket?.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify(frame));
    return true;
  }, []);

  const subscribeFrames = useCallback((listener: (frame: ServerFrame) => void) => {
    frameListenersRef.current.add(listener);
    return () => {
      frameListenersRef.current.delete(listener);
    };
  }, []);

  const value = useMemo<RealtimeContextValue>(
    () => ({
      status,
      sendTyping,
      sendFrame,
      subscribeFrames,
      typingUsers: (conversationId) => [
        ...(typingRef.current.get(conversationId) ?? []),
      ],
      onlineUsers: (conversationId) => [
        ...(onlineRef.current.get(conversationId) ?? []),
      ],
    }),
    // revision 은 타이핑/접속 상태 변경 시 재계산을 트리거한다.
    [status, revision, sendFrame, subscribeFrames],
  );

  return <RealtimeContext.Provider value={value}>{children}</RealtimeContext.Provider>;
}

export function useRealtime(): RealtimeContextValue {
  const value = useContext(RealtimeContext);
  if (!value) throw new Error("useRealtime must be used inside RealtimeProvider");
  return value;
}
