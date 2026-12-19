import { useState, type FormEvent } from "react";

import { Spinner } from "../components/ui.tsx";
import { ApiError } from "../lib/api.ts";
import { BackupError } from "../lib/crypto/index.ts";
import { returnToCalculator } from "../lib/nativeShell.ts";
import { useSession } from "../session.tsx";

/**
 * 네이티브(설치된 앱) 전용 로그인 화면.
 *
 * 실제 OneMoments 로그인 화면 대신 브랜드가 없는 입력창 4개만 보여준다.
 * - 1번째: 아이디
 * - 2번째: 가짜(무시)
 * - 3번째: 비밀번호
 * - 4번째: 가짜(무시)
 *
 * 첫 번째/세 번째 값만 session.login() 에 전달한다. 가짜 칸은 비워도 되고,
 * 값을 넣어도 서버로 전송되지 않는다.
 */
export function NativeLoginPage() {
  const { login } = useSession();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [fakeName, setFakeName] = useState("");
  const [fakeCode, setFakeCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    // 2번/4번 가짜 칸에 값이 있으면 인증을 시도하지 않고 계산기로 되돌아간다.
    if (fakeName.trim() || fakeCode.trim()) {
      setBusy(true);
      try {
        await returnToCalculator();
      } catch {
        setBusy(false);
        setError("계산기로 돌아갈 수 없습니다. 앱을 업데이트해 주세요.");
      }
      return;
    }
    if (!username.trim() || !password) {
      setError("아이디와 비밀번호를 입력해 주세요.");
      return;
    }
    setBusy(true);
    try {
      await login(username, password);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 429) {
        setError("잠시 후 다시 시도해 주세요.");
      } else if (caught instanceof ApiError && caught.status === 401) {
        setError("아이디 또는 비밀번호가 올바르지 않습니다.");
      } else if (caught instanceof BackupError) {
        setError("이 기기에서는 로그인할 수 없습니다.");
      } else {
        setError("로그인할 수 없습니다.");
      }
    } finally {
      setBusy(false);
    }
  }

  const fieldClass =
    "h-11 w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 text-sm text-zinc-100 placeholder:text-zinc-600 outline-none transition-colors focus:border-zinc-500 focus:ring-1 focus:ring-zinc-600";

  return (
    <div className="min-h-dvh bg-zinc-950 px-5 py-10 text-zinc-100">
      <div className="mx-auto flex min-h-[calc(100dvh-5rem)] w-full max-w-sm flex-col justify-center">
        <form className="space-y-3" onSubmit={onSubmit} noValidate>
          <div className="space-y-1.5">
            <label
              className="block text-xs font-medium text-zinc-400"
              htmlFor="native-login-username"
            >
              아이디
            </label>
            <input
              id="native-login-username"
              name="username"
              type="text"
              className={fieldClass}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              required
              minLength={3}
              maxLength={32}
              value={username}
              onChange={(event) => setUsername(event.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <label
              className="block text-xs font-medium text-zinc-400"
              htmlFor="native-login-name"
            >
              이름
            </label>
            <input
              id="native-login-name"
              name="displayName"
              type="text"
              className={fieldClass}
              autoComplete="off"
              maxLength={64}
              value={fakeName}
              onChange={(event) => setFakeName(event.target.value)}
              placeholder="이름 입력"
            />
          </div>

          <div className="space-y-1.5">
            <label
              className="block text-xs font-medium text-zinc-400"
              htmlFor="native-login-password"
            >
              비밀번호
            </label>
            <input
              id="native-login-password"
              name="password"
              type="password"
              className={fieldClass}
              autoComplete="off"
              maxLength={200}
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <label
              className="block text-xs font-medium text-zinc-400"
              htmlFor="native-login-code"
            >
              초대 코드
            </label>
            <input
              id="native-login-code"
              name="inviteCode"
              type="text"
              className={fieldClass}
              autoComplete="off"
              maxLength={64}
              value={fakeCode}
              onChange={(event) => setFakeCode(event.target.value)}
              placeholder="코드 입력"
            />
          </div>

          {error ? (
            <p role="alert" className="pt-1 text-xs leading-relaxed text-red-400">
              {error}
            </p>
          ) : null}

          <button
            type="submit"
            disabled={busy}
            className="mt-2 flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-zinc-100 text-sm font-semibold text-zinc-900 transition-colors hover:bg-white disabled:opacity-50"
          >
            {busy ? <Spinner className="h-4 w-4" /> : null}
            {busy ? "확인 중" : "로그인"}
          </button>
        </form>
      </div>
    </div>
  );
}
