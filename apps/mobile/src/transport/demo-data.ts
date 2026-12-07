import type { RemoteBootstrap, RemoteSessionSnapshot } from "@catmobile/protocol";

export const DEMO_BOOTSTRAP: RemoteBootstrap = {
  desktopName: "Workstation-Win11 (离线演示)",
  platform: "win32",
  version: "2.1.0",
  activeSessionId: "demo-s1",
  sessions: [
    {
      id: "demo-s1",
      path: "D:\\Utools插件\\PiDesktop\\sessions\\s1.jsonl",
      workspace: "D:\\Utools插件\\PiDesktop",
      agentId: "default",
      agentName: "Pi 主助手",
      title: "实现 remote-bridge 监听与鉴权",
      modifiedAt: Date.now() - 10_000,
      messageCount: 8,
      runStatus: "running",
      preview: "正在运行 vitest remote-bridge…"
    },
    {
      id: "demo-s2",
      path: "D:\\Utools插件\\Catmobile\\sessions\\s2.jsonl",
      workspace: "D:\\Utools插件\\Catmobile",
      agentId: "default",
      agentName: "Pi 主助手",
      title: "Catmobile 协议 v1 与补丁单测",
      modifiedAt: Date.now() - 120_000,
      messageCount: 12,
      runStatus: "completed",
      completedAt: Date.now() - 90_000,
      completedOutcome: "completed",
      preview: "已输出 protocol.test.ts 5 项单测"
    },
    {
      id: "demo-s3",
      path: "D:\\Utools插件\\PiDesktop\\sessions\\s3.jsonl",
      workspace: "D:\\Utools插件\\PiDesktop",
      agentId: "auto",
      agentName: "自动化",
      title: "每日依赖安全巡检",
      modifiedAt: Date.now() - 1_100_000,
      messageCount: 4,
      completedAt: Date.now() - 1_050_000,
      completedOutcome: "completed",
      isAutomation: true,
      preview: "发现 0 个高危漏洞，已生成简报"
    }
  ],
  models: [
    { provider: "anthropic", id: "claude-sonnet-4", name: "Claude Sonnet 4", reasoning: true, imageInput: true },
    { provider: "openai", id: "gpt-5.4", name: "GPT-5.4", reasoning: true, imageInput: true },
    { provider: "google", id: "gemini-2.5-pro", name: "Gemini 2.5 Pro", reasoning: true, imageInput: true }
  ],
  permissions: [
    {
      id: "demo-perm-1",
      sessionId: "demo-s1",
      toolName: "bash",
      summary: "执行 shell 命令检查并验证单测",
      args: { command: "git status --short && npx vitest run src/main/remote-bridge.test.ts" },
      risk: "command"
    }
  ],
  questions: [
    {
      id: "demo-q-1",
      sessionId: "demo-s2",
      toolCallId: "tc-plan-1",
      questions: [
        {
          text: "确认《remote-protocol v1 与双通道重连方案》并选择出口：",
          type: "single",
          detail: "- 新增 `remote-protocol.ts` 精简协议 v1\n- 手机端实现 700ms LAN 竞速回落 Relay\n- 可选 AES-256-GCM 端到端信封加密",
          options: ["按当前计划立即实施", "切换实施模型", "提出修改意见"],
          handoffOption: "切换实施模型",
          feedbackOption: "提出修改意见"
        }
      ]
    }
  ],
  automation: {
    tasks: [
      {
        id: "demo-auto-1",
        name: "每日依赖安全巡检",
        kind: "schedule",
        scheduleText: "0 9 * * 1-5",
        prompt: "检查依赖漏洞并输出简报",
        agentId: "default",
        workspace: "D:\\Utools插件\\PiDesktop",
        enabled: true
      }
    ],
    runs: [
      {
        id: "demo-run-1",
        taskId: "demo-auto-1",
        taskName: "重构 remote-watch-coordinator 单测",
        agentId: "default",
        agentName: "Pi 主助手",
        startedAt: Date.now() - 300_000,
        durationMs: 78_000,
        status: "ok",
        trigger: "dispatch",
        workspace: "D:\\Utools插件\\PiDesktop",
        reviewState: "pending",
        completionPolicy: "review",
        changedFileCount: 3,
        preview: "已补齐多设备并发订阅、隐藏格抑制和断线自愈 9 个测试用例，全部通过。"
      }
    ],
    queue: { active: [], queued: [] },
    config: { maxConcurrent: 2, defaultTimeoutMinutes: 30 }
  },
  workspaces: [
    { path: "D:\\Utools插件\\PiDesktop", name: "PiDesktop" },
    { path: "D:\\Utools插件\\Catmobile", name: "Catmobile" }
  ],
  sshHosts: [
    { id: "h1", name: "prod-relay-shanghai", host: "10.0.4.12", port: 22, username: "root", hasPassword: true, connected: true },
    { id: "h2", name: "staging-worker-02", host: "192.168.1.88", port: 22, username: "ops", hasPassword: false, connected: false }
  ],
  sshGroups: [],
  connectedSshHostIds: ["h1"]
};

export const DEMO_SESSION_SNAPSHOT: RemoteSessionSnapshot = {
  revision: 1,
  sessionId: "demo-s1",
  workspace: "D:\\Utools插件\\PiDesktop",
  agentId: "default",
  agentName: "Pi 主助手",
  model: { provider: "anthropic", id: "claude-sonnet-4" },
  thinkingLevel: "high",
  busy: false,
  status: "已完成",
  messages: [
    {
      id: "dm-1",
      role: "user",
      timestamp: Date.now() - 60_000,
      attachments: [{ kind: "image", name: "screen-err.png" }],
      blocks: [{ type: "text", text: "帮我把 `remote-watch-coordinator` 的引用计数接进主进程，并跑一下单测。" }]
    },
    {
      id: "dm-2",
      role: "assistant",
      timestamp: Date.now() - 35_000,
      blocks: [
        { type: "thinking", text: "桌面分屏最大化会发 hidden:true，需要远程协调器拦截以免中断手机流。" },
        { type: "tool-call", id: "de-1", name: "edit", arguments: { path: "src/main/remote-bridge.ts", edits: [{ oldText: "watch(false)", newText: "coordinator.release(id)" }] } },
        { type: "text", text: "已修改 `remote-bridge.ts`，接下来运行单测确认引用计数行为：" },
        { type: "tool-call", id: "de-2", name: "bash", arguments: { command: "npx vitest run remote-bridge" } }
      ]
    },
    {
      id: "dm-3",
      role: "assistant",
      timestamp: Date.now() - 20_000,
      streaming: false,
      blocks: [
        { type: "thinking", text: "单测全绿，整理最终说明返回给用户。" },
        {
          type: "text",
          text: "已完成协调器接入。当桌面与手机同时订阅同一会话时，只有双方都释放才会发送 `watch: false`。\n\n```ts\nexport class RemoteWatchCoordinator {\n  subscribeRemote(clientId: string, sessionId: string) {\n    // refcounted watch\n  }\n}\n```"
        }
      ]
    }
  ],
  executions: [
    {
      id: "de-1",
      name: "edit",
      status: "done",
      summary: "src/main/remote-bridge.ts",
      changedFiles: ["src/main/remote-bridge.ts"],
      patch: "@@ -42,1 +42,1 @@\n-  watch(false);\n+  coordinator.release(id);",
      startedAt: Date.now() - 34_000,
      endedAt: Date.now() - 32_680
    },
    {
      id: "de-2",
      name: "bash",
      status: "done",
      summary: "npx vitest run remote-bridge",
      output: "✓ src/main/remote-bridge.test.ts (9 tests) 412ms",
      startedAt: Date.now() - 32_000,
      endedAt: Date.now() - 29_200
    }
  ],
  queuedMessages: []
};
