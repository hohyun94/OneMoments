import { ArrowRight } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";

import { cn, Spinner } from "../components/ui.tsx";
import { consumePendingAccount, returnToCalculator } from "../lib/nativeShell.ts";
import { useSession } from "../session.tsx";

/**
 * 네이티브(설치된 앱) 전용 로그인 화면.
 *
 * 화면에는 아무 문구도 표시하지 않는다.
 * - 일반 진입: 1번째 입력이 실제 아이디
 * - `sin` + `135246` 진입: 1번째는 가짜, 계정은 one으로 고정
 * - 3번째 입력이 실제 비밀번호
 * - 2/4번째는 가짜(무시)
 *
 * 가짜 칸에 값이 있으면 인증하지 않고 계산기 화면으로 돌아간다.
 */
export function NativeLoginPage() {
  const { login } = useSession();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [fakeName, setFakeName] = useState("");
  const [fakeCode, setFakeCode] = useState("");
  const [pendingAccount, setPendingAccount] = useState<string | null>(null);
  const [hasError, setHasError] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const previousTitle = document.title;
    document.title = "";
    return () => {
      document.title = previousTitle;
    };
  }, []);

  useEffect(() => {
    let active = true;
    let timer: number | undefined;

    const applyPendingAccount = async () => {
      const account = await consumePendingAccount();
      if (!active || !account) return;
      setPendingAccount(account);
      setUsername("");
      setFakeName("");
      setFakeCode("");
      setHasError(false);
      window.setTimeout(() => {
        document.getElementById("native-login-3")?.focus();
      }, 0);
    };

    void applyPendingAccount();
    timer = window.setInterval(() => {
      void applyPendingAccount();
    }, 1000);

    return () => {
      active = false;
      if (timer !== undefined) window.clearInterval(timer);
    };
  }, []);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setHasError(false);

    // 계정이 선택된 경우 1/2/4번은 가짜, 일반 진입에서는 2/4번이 가짜다.
    const fakeInput = pendingAccount
      ? username.trim() || fakeName.trim() || fakeCode.trim()
      : fakeName.trim() || fakeCode.trim();
    if (fakeInput) {
      setBusy(true);
      try {
        await returnToCalculator();
      } catch {
        setBusy(false);
        setHasError(true);
      }
      return;
    }

    const loginUsername = pendingAccount ?? username.trim();
    if (!loginUsername || !password) {
      setHasError(true);
      return;
    }
    setBusy(true);
    try {
      await login(loginUsername, password);
    } catch {
      setHasError(true);
    } finally {
      setBusy(false);
    }
  }


  const fieldClass = cn(
    "h-11 w-full rounded-lg border bg-zinc-900 px-3 text-sm text-zinc-100 outline-none transition-colors",
    hasError
      ? "border-red-500/80 focus:border-red-400 focus:ring-1 focus:ring-red-900/50"
      : "border-zinc-700 focus:border-zinc-500 focus:ring-1 focus:ring-zinc-600",
  );

  return (
    <div className="min-h-dvh bg-zinc-950 px-5 py-10 text-zinc-100">
      <div className="mx-auto flex min-h-[calc(100dvh-5rem)] w-full max-w-sm flex-col justify-center">
        <form className="space-y-3" onSubmit={onSubmit} noValidate>
          <input
            id="native-login-1"
            name="field1"
            type="text"
            className={fieldClass}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={32}
            value={username}
            aria-invalid={hasError}
            onChange={(event) => {
              setUsername(event.target.value);
              setHasError(false);
            }}
          />

          <input
            id="native-login-2"
            name="field2"
            type="text"
            className={fieldClass}
            autoComplete="off"
            maxLength={64}
            value={fakeName}
            aria-invalid={hasError}
            onChange={(event) => {
              setFakeName(event.target.value);
              setHasError(false);
            }}
          />

          <input
            id="native-login-3"
            name="field3"
            type="password"
            className={fieldClass}
            autoComplete="off"
            maxLength={200}
            value={password}
            aria-invalid={hasError}
            onChange={(event) => {
              setPassword(event.target.value);
              setHasError(false);
            }}
          />

          <input
            id="native-login-4"
            name="field4"
            type="text"
            className={fieldClass}
            autoComplete="off"
            maxLength={64}
            value={fakeCode}
            aria-invalid={hasError}
            onChange={(event) => {
              setFakeCode(event.target.value);
              setHasError(false);
            }}
          />

          <button
            type="submit"
            disabled={busy}
            className="mt-2 flex h-11 w-full items-center justify-center rounded-lg bg-zinc-100 text-zinc-900 transition-colors hover:bg-white disabled:opacity-50"
          >
            {busy ? (
              <Spinner className="h-5 w-5" />
            ) : (
              <ArrowRight className="h-5 w-5" aria-hidden />
            )}
          </button>
        </form>
      </div>
    </div>
  );
}

