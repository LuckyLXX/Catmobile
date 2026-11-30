# Catmobile Relay

极简无状态 WebSocket 哑中转服务，仅按 `deviceId` 与 `peerId` 双向转发帧，不持久化任何会话内容或密钥。

## 环境变量

- `PORT`：监听端口（默认 `8787`）
- `HOST`：监听地址（默认 `0.0.0.0`）
- `RELAY_ACCESS_KEY`：可选，桌面端注册中转服务时的校验密钥

## 健康检查

`GET /healthz` 返回 `{ ok: true, desktops, clients, uptimeSec }`。

## Docker 启动

在仓库根目录执行：

```bash
docker build -f apps/relay/Dockerfile -t catmobile-relay .
docker run -d -p 8787:8787 -e RELAY_ACCESS_KEY=your-key --restart unless-stopped catmobile-relay
```

配合 Caddy (`Caddyfile.example`) 自动申请 HTTPS 证书即可提供 `wss://relay.your-domain.com/ws`。
