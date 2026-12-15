import type { ChatHub } from "./hub.js";

/**
 * 온라인 기기 조회(프로세스 로컬).
 *
 * WS 연결은 인스턴스별로 존재하므로 이 조회는 **이 인스턴스에 연결된 기기**만 안다
 * (기존 presence 스냅샷과 같은 한계다. 다중 인스턴스에서 정확히 하려면 Redis presence 가 필요하다).
 * `createRealtime` 이 만든 hub 를 등록하고, 라우터(통화 대상 기기 조회)와 WS(대상 기기 검증)가 함께 쓴다.
 */
export class PresenceRegistry {
  #hub: ChatHub | null = null;

  setHub(hub: ChatHub): void {
    this.#hub = hub;
  }

  /** 같은 hub 일 때만 해제한다(테스트 등에서 여러 컨텍스트가 겹칠 때 보호). */
  clearHub(hub: ChatHub): void {
    if (this.#hub === hub) this.#hub = null;
  }

  /** 사용자에게 현재 WS 로 연결된 기기 ID 목록. */
  onlineDeviceIds(userId: string): string[] {
    if (!this.#hub) return [];
    return [...this.#hub.connectionsForUsers([userId])].map(
      (connection) => connection.deviceId,
    );
  }

  isDeviceOnline(userId: string, deviceId: string): boolean {
    return this.onlineDeviceIds(userId).includes(deviceId);
  }
}

/** 기본 레지스트리(단일 프로세스에서 app 라우터와 realtime 이 함께 사용). */
export const defaultPresence = new PresenceRegistry();
