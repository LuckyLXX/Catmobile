import { beforeEach, describe, expect, it } from "vitest";
import { useAppStore } from "./app-store";

describe("useAppStore (demo mode & theme)", () => {
  beforeEach(() => {
    localStorage.clear();
    useAppStore.setState({
      demoMode: false,
      route: "pairing",
      permissions: [],
      questions: [],
      sessions: []
    });
  });

  it("loads demo mode, resolves permissions, and switches routes", async () => {
    useAppStore.getState().enterDemoMode();
    expect(useAppStore.getState().demoMode).toBe(true);
    expect(useAppStore.getState().route).toBe("sessions");
    expect(useAppStore.getState().permissions.length).toBe(1);

    const permId = useAppStore.getState().permissions[0]!.id;
    await useAppStore.getState().resolvePermission(permId, "allow-once");
    expect(useAppStore.getState().permissions.length).toBe(0);
  });

  it("persists theme selection", () => {
    useAppStore.getState().setTheme("light");
    expect(useAppStore.getState().theme).toBe("light");
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
  });
});
