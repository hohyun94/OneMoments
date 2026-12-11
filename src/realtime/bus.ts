import { randomUUID } from "node:crypto";

import { createClient } from "redis";

import type { MessageKeyRow, MessageRow } from "../db/schema.js";
import type { CallServerFrame } from "../types/protocol.js";

export interface MessageEvent {
  type: "message.created";
  conversationId: string;
  message: MessageRow;
  keys: MessageKeyRow[];
  participantUserIds: string[];
}

export interface MessageDeletedEvent {
  type: "message.deleted";
  conversationId: string;
  messageIds: string[];
  participantUserIds: string[];
}

/** 한 사용자에게서만 메시지를 숨겼을 때 그 사용자의 다른 기기에 알린다. */
export interface MessageHiddenEvent {
  type: "message.hidden";
  conversationId: string;
  messageIds: string[];
  userId: string;
}

/**
 * 통화 시그널링 중계(서버는 저장하지 않는다).
 * 대화 참여자 연결로 보내되 **발신자(사용자)의 모든 기기**에는 되돌리지 않는다.
 * (발신 기기만 제외하면 같은 계정의 다른 기기가 수신 벨을 울린다.)
 */
export interface CallEvent {
  type: "call.relay";
  conversationId: string;
  participantUserIds: string[];
  fromUserId: string;
  fromDeviceId: string;
  /** 수락 이후 시그널링을 상대의 특정 기기로만 보낼 때 쓴다(없으면 상대 사용자의 모든 기기). */
  toDeviceId?: string;
  frame: CallServerFrame;
}

/**
 * 내 기기끼리 이력 공유 요청. 서버는 키를 저장하지 않고 이벤트만 중계한다.
 * excludeDeviceId(요청 기기)에는 되돌리지 않는다.
 */
export interface HistorySyncEvent {
  type: "history.sync";
  userId: string;
  excludeDeviceId: string;
  conversationId: string;
}

/** 다른 기기가 추가한 이력 봉투 알림(대상 기기가 이력을 새로고침한다). */
export interface MessageKeysSharedEvent {
  type: "message.keys.shared";
  userId: string;
  excludeDeviceId: string;
  conversationId: string;
  messageIds: string[];
}

export type RealtimeEvent =
  | MessageEvent
  | MessageDeletedEvent
  | MessageHiddenEvent
  | HistorySyncEvent
  | MessageKeysSharedEvent
  | CallEvent;

export type MessageListener = (event: RealtimeEvent) => void;

export interface MessageBus {
  subscribe(listener: MessageListener): () => void;
  publish(event: RealtimeEvent): void;
  close(): Promise<void>;
}

/** 단일 프로세스용 버스(테스트·개발 기본). */
export class LocalMessageBus implements MessageBus {
  readonly #listeners = new Set<MessageListener>();

  subscribe(listener: MessageListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  publish(event: RealtimeEvent): void {
    for (const listener of this.#listeners) {
      try {
        listener(event);
      } catch (error) {
        console.error(
          JSON.stringify({
            level: "error",
            event: "message_bus_listener_failed",
            message: error instanceof Error ? error.message : String(error),
          }),
        );
      }
    }
  }

  async close(): Promise<void> {
    this.#listeners.clear();
  }
}

export type SerializedRealtimeEvent =
  | {
      type: "message.created";
      conversationId: string;
      message: Record<string, unknown> & { createdAt: string };
      keys: Array<Record<string, unknown> & { createdAt: string }>;
      participantUserIds: string[];
    }
  | {
      type: "message.deleted";
      conversationId: string;
      messageIds: string[];
      participantUserIds: string[];
    }
  | {
      type: "message.hidden";
      conversationId: string;
      messageIds: string[];
      userId: string;
    }
  | {
      type: "history.sync";
      userId: string;
      excludeDeviceId: string;
      conversationId: string;
    }
  | {
      type: "message.keys.shared";
      userId: string;
      excludeDeviceId: string;
      conversationId: string;
      messageIds: string[];
    }
  | {
      type: "call.relay";
      conversationId: string;
      participantUserIds: string[];
      fromUserId: string;
      fromDeviceId: string;
      toDeviceId?: string;
      frame: CallServerFrame;
    };

export function serializeMessageEvent(event: RealtimeEvent): SerializedRealtimeEvent {
  if (event.type === "call.relay") {
    return {
      type: "call.relay",
      conversationId: event.conversationId,
      participantUserIds: event.participantUserIds,
      fromUserId: event.fromUserId,
      fromDeviceId: event.fromDeviceId,
      ...(event.toDeviceId ? { toDeviceId: event.toDeviceId } : {}),
      frame: event.frame,
    };
  }
  if (event.type === "message.deleted") {
    return {
      type: "message.deleted",
      conversationId: event.conversationId,
      messageIds: event.messageIds,
      participantUserIds: event.participantUserIds,
    };
  }
  if (event.type === "message.hidden") {
    return {
      type: "message.hidden",
      conversationId: event.conversationId,
      messageIds: event.messageIds,
      userId: event.userId,
    };
  }
  if (event.type === "history.sync") {
    return {
      type: "history.sync",
      userId: event.userId,
      excludeDeviceId: event.excludeDeviceId,
      conversationId: event.conversationId,
    };
  }
  if (event.type === "message.keys.shared") {
    return {
      type: "message.keys.shared",
      userId: event.userId,
      excludeDeviceId: event.excludeDeviceId,
      conversationId: event.conversationId,
      messageIds: event.messageIds,
    };
  }
  return {
    type: "message.created",
    conversationId: event.conversationId,
    message: { ...event.message, createdAt: event.message.createdAt.toISOString() },
    keys: event.keys.map((key) => ({
      ...key,
      createdAt: key.createdAt.toISOString(),
    })),
    participantUserIds: event.participantUserIds,
  };
}

export function deserializeMessageEvent(data: SerializedRealtimeEvent): RealtimeEvent {
  if (data.type === "call.relay") {
    return {
      type: "call.relay",
      conversationId: data.conversationId,
      participantUserIds: data.participantUserIds,
      fromUserId: data.fromUserId,
      fromDeviceId: data.fromDeviceId,
      ...(data.toDeviceId ? { toDeviceId: data.toDeviceId } : {}),
      frame: data.frame,
    };
  }
  if (data.type === "message.deleted") {
    return {
      type: "message.deleted",
      conversationId: data.conversationId,
      messageIds: data.messageIds,
      participantUserIds: data.participantUserIds,
    };
  }
  if (data.type === "message.hidden") {
    return {
      type: "message.hidden",
      conversationId: data.conversationId,
      messageIds: data.messageIds,
      userId: data.userId,
    };
  }
  if (data.type === "history.sync") {
    return {
      type: "history.sync",
      userId: data.userId,
      excludeDeviceId: data.excludeDeviceId,
      conversationId: data.conversationId,
    };
  }
  if (data.type === "message.keys.shared") {
    return {
      type: "message.keys.shared",
      userId: data.userId,
      excludeDeviceId: data.excludeDeviceId,
      conversationId: data.conversationId,
      messageIds: data.messageIds,
    };
  }
  return {
    type: "message.created",
    conversationId: data.conversationId,
    message: {
      ...data.message,
      createdAt: new Date(data.message.createdAt),
    } as MessageRow,
    keys: data.keys.map(
      (key) =>
        ({
          ...key,
          createdAt: new Date(key.createdAt),
        }) as MessageKeyRow,
    ),
    participantUserIds: data.participantUserIds,
  };
}

type RedisClient = ReturnType<typeof createClient>;

/**
 * Redis/Dragonfly pub/sub 팬아웃.
 * 같은 인스턴스의 publish 는 로컬에서 즉시 전달하고, 다른 인스턴스에는 Redis 로 전파한다.
 * Redis 장애 시에도 단일 인스턴스 동작은 유지된다.
 */
export class RedisMessageBus implements MessageBus {
  readonly #instanceId = randomUUID();
  readonly #local = new LocalMessageBus();

  private constructor(
    private readonly channel: string,
    private readonly publisher: RedisClient,
    private readonly subscriber: RedisClient,
  ) {}

  static async create(url: string, channel: string): Promise<RedisMessageBus> {
    const publisher = createClient({ url });
    const subscriber = createClient({ url });
    const logError = (error: unknown) => {
      console.error(
        JSON.stringify({
          level: "error",
          event: "redis_error",
          message: error instanceof Error ? error.message : String(error),
        }),
      );
    };
    publisher.on("error", logError);
    subscriber.on("error", logError);

    await publisher.connect();
    await subscriber.connect();

    const bus = new RedisMessageBus(channel, publisher, subscriber);
    await subscriber.subscribe(channel, (message) => bus.handle(message));
    return bus;
  }

  subscribe(listener: MessageListener): () => void {
    return this.#local.subscribe(listener);
  }

  publish(event: RealtimeEvent): void {
    // 같은 인스턴스의 연결에는 즉시 전달한다.
    this.#local.publish(event);
    const payload = JSON.stringify({
      origin: this.#instanceId,
      event: serializeMessageEvent(event),
    });
    void this.publisher.publish(this.channel, payload).catch((error: unknown) => {
      console.error(
        JSON.stringify({
          level: "error",
          event: "redis_publish_failed",
          message: error instanceof Error ? error.message : String(error),
        }),
      );
    });
  }

  private handle(raw: string): void {
    try {
      const parsed = JSON.parse(raw) as {
        origin?: unknown;
        event?: SerializedRealtimeEvent;
      };
      if (parsed.origin === this.#instanceId || !parsed.event) return;
      this.#local.publish(deserializeMessageEvent(parsed.event));
    } catch (error) {
      console.error(
        JSON.stringify({
          level: "error",
          event: "redis_message_invalid",
          message: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  }

  async close(): Promise<void> {
    await this.#local.close();
    await Promise.allSettled([
      this.subscriber.unsubscribe(this.channel),
      this.publisher.quit(),
      this.subscriber.quit(),
    ]);
  }
}

export async function createMessageBus(config: {
  redisUrl: string | null;
  redisChannel: string;
}): Promise<MessageBus> {
  if (config.redisUrl) {
    return RedisMessageBus.create(config.redisUrl, config.redisChannel);
  }
  return new LocalMessageBus();
}
