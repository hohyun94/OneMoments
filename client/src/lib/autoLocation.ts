/**
 * 채팅 시작 시 현재 위치 1회 자동 전송 동의.
 *
 * 위치 전송은 **이 기기(브라우저)에서만** 일어나므로 계정이 아니라 기기 로컬에 저장한다.
 * 기본값은 꺼짐이며, 사용자가 기기 설정에서 직접 켠 경우에만 동작한다.
 */
const KEY = "onemoments.autoLocationOnChatStart";

function storage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function autoLocationOnChatStartEnabled(): boolean {
  try {
    return storage()?.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function setAutoLocationOnChatStart(enabled: boolean): void {
  try {
    if (enabled) storage()?.setItem(KEY, "1");
    else storage()?.removeItem(KEY);
  } catch {
    // 저장소를 사용할 수 없으면 기능도 켜지지 않은 것으로 둔다.
  }
}
