interface NativeShellBridge {
  returnToCalculator?(): Promise<void>;
}

interface CapacitorShellGlobal {
  isNativePlatform?: () => boolean;
  Plugins?: Record<string, unknown>;
}

/**
 * 네이티브 셸의 계산기 화면으로 돌아간다.
 * NativePushPlugin.returnToCalculator 가 설치된 APK(1.4+)에서만 동작한다.
 */
export async function returnToCalculator(): Promise<void> {
  if (typeof window === "undefined") {
    throw new Error("Native calculator bridge unavailable");
  }
  const capacitor = (window as unknown as { Capacitor?: CapacitorShellGlobal }).Capacitor;
  if (!capacitor?.isNativePlatform?.()) {
    throw new Error("Native calculator bridge unavailable");
  }
  const plugin = capacitor.Plugins?.NativePush as NativeShellBridge | undefined;
  if (!plugin || typeof plugin.returnToCalculator !== "function") {
    throw new Error("Native calculator bridge unavailable");
  }
  await plugin.returnToCalculator();
}
