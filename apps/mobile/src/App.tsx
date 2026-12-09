import { useEffect } from "react";
import { Icon, type IconName } from "./components/Icon";
import { PairingScreen } from "./features/pairing/PairingScreen";
import { SessionsScreen } from "./features/sessions/SessionsScreen";
import { ChatScreen } from "./features/chat/ChatScreen";
import { ApprovalsScreen } from "./features/approvals/ApprovalsScreen";
import { AutomationScreen } from "./features/automation/AutomationScreen";
import { FilesScreen } from "./features/files/FilesScreen";
import { TerminalScreen } from "./features/terminal/TerminalScreen";
import { useAppStore, type MainTab } from "./store/app-store";
import { registerNativeLifecycle } from "./transport/native";

export function App() {
  const route = useAppStore((s) => s.route);
  const toast = useAppStore((s) => s.toast);
  const permissions = useAppStore((s) => s.permissions);
  const questions = useAppStore((s) => s.questions);
  const init = useAppStore((s) => s.init);
  const setRoute = useAppStore((s) => s.setRoute);
  const handleAppResume = useAppStore((s) => s.handleAppResume);

  useEffect(() => {
    init();
    const unsub = registerNativeLifecycle({
      onResume: () => {
        void handleAppResume();
      },
      onBackButton: () => {
        const cur = useAppStore.getState().route;
        if (cur === "chat" || cur === "pairing") {
          useAppStore.getState().setRoute("sessions");
          return true;
        }
        if (cur !== "sessions") {
          useAppStore.getState().setRoute("sessions");
          return true;
        }
        return false;
      }
    });
    return unsub;
  }, []);

  const pendingApprovals = permissions.length + questions.length;
  const showBottomTabs = route !== "chat" && route !== "pairing";

  const tabs: Array<{ id: MainTab; label: string; icon: IconName; badge?: number }> = [
    { id: "sessions", label: "对话", icon: "chat" },
    { id: "approvals", label: "审批", icon: "shield", badge: pendingApprovals },
    { id: "automation", label: "自动化", icon: "bolt" },
    { id: "files", label: "文件", icon: "folder" },
    { id: "terminal", label: "终端", icon: "terminal" }
  ];

  return (
    <div className="app-shell">
      {toast ? <div className="toast-pill">{toast}</div> : null}

      {route === "pairing" ? (
        <PairingScreen />
      ) : route === "chat" ? (
        <ChatScreen />
      ) : route === "approvals" ? (
        <ApprovalsScreen />
      ) : route === "automation" ? (
        <AutomationScreen />
      ) : route === "files" ? (
        <FilesScreen />
      ) : route === "terminal" ? (
        <TerminalScreen />
      ) : (
        <SessionsScreen />
      )}

      {showBottomTabs ? (
        <nav className="tab-bar" aria-label="主导航">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`tab-item ${route === t.id ? "active" : ""}`}
              onClick={() => setRoute(t.id)}
            >
              <Icon name={t.icon} size={18} />
              <span>{t.label}</span>
              {t.badge ? <span className="tab-badge tabular">{t.badge}</span> : null}
            </button>
          ))}
        </nav>
      ) : null}
    </div>
  );
}
