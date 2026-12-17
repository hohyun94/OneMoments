import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { Outlet } from "react-router-dom";

import { CallProvider } from "../calls.tsx";
import { api } from "../lib/api.ts";
import { registerNativePush } from "../lib/nativePush.ts";
import { initAutoPush } from "../lib/push.ts";
import { RealtimeProvider } from "../realtime.tsx";
import { useSession } from "../session.tsx";
import type { ConversationSummary } from "../types.ts";

/**
 * 로그인 후 모든 화면을 감싸는 실시간 레이아웃.
 *
 * 채팅 화면에서만 연결하면 기기 관리·Moments·연락처 화면에서 수신 벨을 놓치므로,
 * 세션이 있는 동안 WS 와 통화 컨텍스트를 앱 전체에 유지한다.
 */
export function RealtimeLayout() {
  const { session, identity } = useSession();
  const enabled = Boolean(session) && Boolean(identity);
  const conversationsQuery = useQuery({
    queryKey: ["conversations"],
    queryFn: () =>
      api<{ conversations: ConversationSummary[] }>("/api/conversations").then(
        (response) => response.conversations,
      ),
    enabled,
    refetchInterval: 30_000,
  });
  const conversationIds = (conversationsQuery.data ?? []).map((item) => item.id);

  // 네이티브 앱이면 FCM 토큰을 서버에 등록한다(백그라운드/잠금 통화 수신용).
  useEffect(() => {
    if (!enabled) return;
    void registerNativePush();
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void registerNativePush();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [enabled]);

  // 웹 알림은 "기본 켜짐": 권한이 있으면 즉시 구독을 복구하고, 없으면 첫 제스처에서 한 번 묻는다.
  // (사용자가 직접 "알림 끄기"를 누른 브라우저·차단된 브라우저·네이티브 앱에서는 동작하지 않는다.)
  useEffect(() => {
    if (!enabled) return;
    return initAutoPush();
  }, [enabled]);

  return (
    <RealtimeProvider enabled={enabled} conversationIds={conversationIds}>
      <CallProvider>
        <Outlet />
      </CallProvider>
    </RealtimeProvider>
  );
}
