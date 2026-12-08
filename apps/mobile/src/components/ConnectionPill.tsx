import { Icon } from "./Icon";
import { useAppStore } from "../store/app-store";

export function ConnectionPill() {
  const connection = useAppStore((s) => s.connection);
  const setRoute = useAppStore((s) => s.setRoute);

  if (connection.phase === "connected") {
    if (connection.channel === "lan") {
      return (
        <button type="button" className="link-pill lan tabular" onClick={() => setRoute("pairing")}>
          <span className="dot dot-emerald dot-pulse" />
          LAN{connection.latencyMs ? ` · ${connection.latencyMs}ms` : ""}
        </button>
      );
    }
    return (
      <button type="button" className="link-pill relay tabular" onClick={() => setRoute("pairing")}>
        {connection.e2ee ? <Icon name="lock" size={11} /> : <span className="dot dot-accent" />}
        Relay{connection.e2ee ? " E2EE" : ""}{connection.latencyMs ? ` · ${connection.latencyMs}ms` : ""}
      </button>
    );
  }

  if (connection.phase === "connecting" || connection.phase === "reconnecting") {
    return (
      <button
        type="button"
        className="link-pill reconnecting"
        onClick={() => setRoute("pairing")}
        title={connection.error ?? "正在尝试连接桌面端"}
      >
        <span className="dot dot-amber dot-pulse" />
        {connection.phase === "connecting" ? "连接中" : "重连中"}
      </button>
    );
  }

  // 致命鉴权/配置错误：重连已停止，必须把原因摆出来，否则用户只能看到一直连不上。
  if (connection.error) {
    return (
      <button
        type="button"
        className="link-pill"
        onClick={() => setRoute("pairing")}
        title={connection.error}
      >
        <span className="dot dot-rose" />
        连接失败
      </button>
    );
  }

  return (
    <button type="button" className="link-pill" onClick={() => setRoute("pairing")}>
      <span className="dot dot-subtle" />
      未连接
    </button>
  );
}
