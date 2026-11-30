import { Capacitor } from "@capacitor/core";
import { App } from "@capacitor/app";
import { Haptics, ImpactStyle } from "@capacitor/haptics";
import { LocalNotifications } from "@capacitor/local-notifications";
import { StatusBar, Style } from "@capacitor/status-bar";

export function isNativePlatform(): boolean {
  return Capacitor.isNativePlatform();
}

export async function hapticLight(): Promise<void> {
  if (!isNativePlatform()) return;
  try {
    await Haptics.impact({ style: ImpactStyle.Light });
  } catch {
    // ignore
  }
}

export async function syncStatusBarTheme(theme: "dark" | "light"): Promise<void> {
  if (!isNativePlatform()) return;
  try {
    await StatusBar.setStyle({ style: theme === "dark" ? Style.Dark : Style.Light });
    await StatusBar.setBackgroundColor({ color: theme === "dark" ? "#111114" : "#ffffff" });
  } catch {
    // ignore
  }
}

export async function notifyPendingAction(title: string, body: string): Promise<void> {
  if (!isNativePlatform()) return;
  if (typeof document !== "undefined" && document.visibilityState === "visible") return;
  try {
    const perm = await LocalNotifications.checkPermissions();
    if (perm.display !== "granted") {
      const req = await LocalNotifications.requestPermissions();
      if (req.display !== "granted") return;
    }
    await LocalNotifications.schedule({
      notifications: [
        {
          id: Math.floor(Date.now() % 2_000_000_000),
          title,
          body,
          schedule: { at: new Date(Date.now() + 100) }
        }
      ]
    });
  } catch {
    // ignore
  }
}

export function registerNativeLifecycle(handlers: {
  onResume?: () => void;
  onBackButton?: () => boolean;
}): () => void {
  if (!isNativePlatform()) return () => {};
  const cleanups: Array<() => void> = [];

  void App.addListener("appStateChange", ({ isActive }) => {
    if (isActive) handlers.onResume?.();
  }).then((handle) => cleanups.push(() => void handle.remove()));

  void App.addListener("backButton", () => {
    const handled = handlers.onBackButton?.() ?? false;
    if (!handled) {
      void App.exitApp();
    }
  }).then((handle) => cleanups.push(() => void handle.remove()));

  return () => {
    for (const fn of cleanups) fn();
  };
}
