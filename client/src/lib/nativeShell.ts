interface NativeShellBridge {
  returnToCalculator?(): Promise<void>;
  consumePendingAccount?(): Promise<{ username?: string }>;
}

interface CapacitorShellGlobal {
  isNativePlatform?: () => boolean;
  Plugins?: Record<string, unknown>;
}

function nativeShellPlugin(): NativeShellBridge | null {
  if (typeof window === "undefined") return null;
  const capacitor = (window as unknown as { Capacitor?: CapacitorShellGlobal }).Capacitor;
  if (!capacitor?.isNativePlatform?.()) return null;
  return (capacitor.Plugins?.NativePush as NativeShellBridge | undefined) ?? null;
}

/**
 * 네이티브 셸의 계산기 화면으로 돌아간다.
 * NativePushPlugin.returnToCalculator 가 설치된 APK(1.4+)에서만 동작한다.
 */
export async function returnToCalculator(): Promise<void> {
  const plugin = nativeShellPlugin();
  if (!plugin || typeof plugin.returnToCalculator !== "function") {
    throw new Error("Native calculator bridge unavailable");
  }
  await plugin.returnToCalculator();
}

/**
 * 계산기에서 sin + 135246 으로 선택한 계정을 한 번만 가져온다.
 * APK 1.6+ 에서만 값을 반환하고, 구버전/웹에서는 null.
 */
export async function consumePendingAccount(): Promise<string | null> {
  const plugin = nativeShellPlugin();
  if (!plugin || typeof plugin.consumePendingAccount !== "function") return null;
  try {
    const result = await plugin.consumePendingAccount();
    return typeof result?.username === "string" && result.username ? result.username : null;
  } catch {
    return null;
  }
}
