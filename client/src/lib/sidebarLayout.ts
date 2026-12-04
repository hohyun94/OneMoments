/**
 * 좌측 대화 목록(사이드바) 접기 상태.
 *
 * 서버에 저장하지 않고 기기 로컬(localStorage)에만 둔다.
 * 계정(userId)별로 분리해 같은 브라우저의 다른 계정과 섞이지 않게 한다.
 * 실제 접기는 데스크톱(md 이상) 레이아웃에만 적용되고, 모바일은 기존처럼 전체 화면을 쓴다.
 */
const KEY_PREFIX = "onemoments:sidebarCollapsed:";

function storage(): Storage | null {
  if (typeof localStorage === "undefined") return null;
  return localStorage;
}

export function loadSidebarCollapsed(userId: string): boolean {
  return storage()?.getItem(`${KEY_PREFIX}${userId}`) === "1";
}

/** 접기 상태를 저장하고 저장된 값을 그대로 돌려준다. */
export function saveSidebarCollapsed(userId: string, collapsed: boolean): boolean {
  storage()?.setItem(`${KEY_PREFIX}${userId}`, collapsed ? "1" : "0");
  return collapsed;
}
