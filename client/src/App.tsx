import { KeyRound, Lock, LogOut } from "lucide-react";
import { lazy, Suspense, type ReactNode } from "react";
import { Navigate, Route, Routes } from "react-router-dom";

import { Button, Card, Spinner } from "./components/ui.tsx";
import { isNativeAppShell } from "./lib/appUpdate.ts";
import { AuthPage } from "./pages/AuthPage.tsx";
import { NativeLoginPage } from "./pages/NativeLoginPage.tsx";
import { OAuthLanding } from "./pages/OAuthLanding.tsx";
import { ChatPage } from "./pages/ChatPage.tsx";
import { DevicesPage } from "./pages/DevicesPage.tsx";
import { InvitePage } from "./pages/InvitePage.tsx";
import { RealtimeLayout } from "./pages/RealtimeLayout.tsx";
import { useSession } from "./session.tsx";

// 관리자 화면은 allowlist 사용자만 진입하므로 일반 사용자 번들에 포함하지 않는다.
const AdminPage = lazy(() =>
  import("./pages/AdminPage.tsx").then((module) => ({ default: module.AdminPage })),
);

// 실시간 위치 공유(화면이 켜져 있는 동안만 갱신).
const LiveLocationPage = lazy(() =>
  import("./pages/LiveLocationPage.tsx").then((module) => ({
    default: module.LiveLocationPage,
  })),
);

// Moments 화면도 필요할 때만 로드한다.
const DiaryPage = lazy(() =>
  import("./pages/DiaryPage.tsx").then((module) => ({
    default: module.DiaryPage,
  })),
);
// Moments 화면도 필요할 때만 로드한다.
const MomentsPage = lazy(() =>
  import("./pages/MomentsPage.tsx").then((module) => ({
    default: module.MomentsPage,
  })),
);

const ContactsPage = lazy(() =>
  import("./pages/ContactsPage.tsx").then((module) => ({
    default: module.ContactsPage,
  })),
);

function Splash() {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-zinc-50">
      <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-accent-600 text-accent-contrast">
        <Lock className="h-6 w-6" aria-hidden />
      </span>
      <Spinner className="h-5 w-5 text-accent-600" />
    </div>
  );
}

function MissingKeys() {
  const { logout, session } = useSession();
  return (
    <div className="flex min-h-dvh items-center justify-center bg-zinc-50 px-4">
      <Card className="w-full max-w-md p-6 text-center">
        <span className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-50 text-amber-600">
          <KeyRound className="h-6 w-6" aria-hidden />
        </span>
        <h1 className="text-lg font-semibold text-zinc-900">이 기기의 키가 없습니다</h1>
        <p className="mt-2 text-sm leading-relaxed text-zinc-500">
          {session ? `@${session.user.username} ` : ""}
          세션은 남아 있지만 이 브라우저에 기기 키가 없어 메시지를 읽거나 보낼 수 없습니다.
          로그아웃 후 다시 로그인하면 이 기기에 새 키가 만들어집니다(과거 이력은 복호화되지
          않습니다).
        </p>
        <Button className="mt-5 w-full" onClick={() => void logout()}>
          <LogOut className="h-4 w-4" aria-hidden />
          로그아웃하고 다시 로그인
        </Button>
      </Card>
    </div>
  );
}

function Guard({ children }: { children: ReactNode }) {
  const { status } = useSession();
  if (status === "loading") return <Splash />;
  if (status === "anonymous") {
    // 설치된 앱에서는 OneMoments 로그인 화면 대신 브랜드 없는 4칸 로그인만 보여준다.
    return isNativeAppShell() ? <NativeLoginPage /> : <AuthPage />;
  }
  if (status === "missing-keys") return <MissingKeys />;
  return <>{children}</>;
}

export function App() {
  return (
    <Routes>
      {/* Google OAuth 복귀: 로그인/가입/연결을 티켓으로 마무리한다. */}
      <Route path="/oauth/callback" element={<OAuthLanding />} />
      {/* 로그인 후 모든 화면에 실시간(WS)과 통화 상태를 유지한다. */}
      <Route
        element={
          <Guard>
            <RealtimeLayout />
          </Guard>
        }
      >
        <Route path="/" element={<ChatPage />} />
        <Route path="/c/:conversationId" element={<ChatPage />} />
        <Route path="/join/:token" element={<InvitePage />} />
        <Route path="/devices" element={<DevicesPage />} />
        <Route
          path="/moments"
          element={
            <Suspense fallback={<Splash />}>
              <MomentsPage />
            </Suspense>
          }
        />
        <Route
          path="/diary"
          element={
            <Suspense fallback={<Splash />}>
              <DiaryPage />
            </Suspense>
          }
        />
        <Route
          path="/live"
          element={
            <Suspense fallback={<Splash />}>
              <LiveLocationPage />
            </Suspense>
          }
        />
        <Route
          path="/contacts"
          element={
            <Suspense fallback={<Splash />}>
              <ContactsPage />
            </Suspense>
          }
        />
        <Route
          path="/admin"
          element={
            <Suspense fallback={<Splash />}>
              <AdminPage />
            </Suspense>
          }
        />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
