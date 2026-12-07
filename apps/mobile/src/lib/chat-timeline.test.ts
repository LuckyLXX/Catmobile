import { describe, expect, it } from "vitest";
import type { RemoteChatMessage, RemoteToolExecution } from "@catmobile/protocol";
import {
  actionTimelineSegments,
  actionTimelineStats,
  createAssistantMessageGrouper,
  createMessageExecutionSubsetter,
  formatProcessDuration,
  formatToolDuration,
  groupAssistantMessages,
  splitActionTimeline,
  toolCallTargetSummary,
  toolLabel
} from "./chat-timeline";

describe("chat-timeline helpers", () => {
  it("merges consecutive assistant messages in chronological order without crossing user/extension messages", () => {
    const messages: RemoteChatMessage[] = [
      { id: "u1", role: "user", timestamp: 1000, blocks: [{ type: "text", text: "部署 v2.6.0" }] },
      {
        id: "a1",
        role: "assistant",
        timestamp: 2000,
        blocks: [
          { type: "tool-call", id: "tc1", name: "bash", arguments: { command: "gh run view 1" } },
          { type: "thinking", text: "CI 成功，查看日志" }
        ]
      },
      {
        id: "a2",
        role: "assistant",
        timestamp: 8000,
        blocks: [
          { type: "text", text: "CI 全绿，下载产物：" },
          { type: "tool-call", id: "tc2", name: "bash", arguments: { command: "gh release view v2.6.0" } }
        ]
      },
      {
        id: "a3",
        role: "assistant",
        timestamp: 15000,
        blocks: [{ type: "text", text: "v2.6.0 已发布并安装完毕。" }]
      },
      { id: "e1", role: "extension", timestamp: 16000, blocks: [{ type: "text", text: "Hook context" }] },
      { id: "a4", role: "assistant", timestamp: 17000, blocks: [{ type: "text", text: "后续回复" }] }
    ];

    const grouped = groupAssistantMessages(messages);
    expect(grouped).toHaveLength(4);
    expect(grouped.map((m) => m.role)).toEqual(["user", "assistant", "extension", "assistant"]);

    const merged = grouped[1]!;
    expect(merged.id).toBe("a1");
    expect(merged.timestamp).toBe(2000);
    expect(merged.endedTimestamp).toBe(15000);
    expect(merged.blocks.map((b) => b.type)).toEqual(["tool-call", "thinking", "text", "tool-call", "text"]);
  });

  it("preserves grouped object identity for unchanged historical turns", () => {
    const grouper = createAssistantMessageGrouper();
    const u1: RemoteChatMessage = { id: "u1", role: "user", timestamp: 100, blocks: [{ type: "text", text: "hi" }] };
    const a1: RemoteChatMessage = { id: "a1", role: "assistant", timestamp: 200, blocks: [{ type: "text", text: "hello" }] };
    const u2: RemoteChatMessage = { id: "u2", role: "user", timestamp: 300, blocks: [{ type: "text", text: "next" }] };
    const a2v1: RemoteChatMessage = { id: "a2", role: "assistant", timestamp: 400, streaming: true, blocks: [{ type: "thinking", text: "step 1" }] };
    const a2v2: RemoteChatMessage = { id: "a2", role: "assistant", timestamp: 400, streaming: true, blocks: [{ type: "thinking", text: "step 1..." }] };

    const first = grouper([u1, a1, u2, a2v1]);
    const second = grouper([u1, a1, u2, a2v2]);

    expect(second[0]).toBe(first[0]);
    expect(second[1]).toBe(first[1]);
    expect(second[2]).toBe(first[2]);
    expect(second[3]).not.toBe(first[3]);
  });

  it("preserves interleaved thinking, tool-call, and intermediate text order while separating final trailing output", () => {
    const merged: RemoteChatMessage = {
      id: "a1",
      role: "assistant",
      timestamp: 1000,
      blocks: [
        { type: "tool-call", id: "tc1", name: "bash", arguments: { command: "echo 1" } },
        { type: "thinking", text: "第一段思考" },
        { type: "text", text: "中间汇报：" },
        { type: "tool-call", id: "tc2", name: "read", arguments: { path: "src/app.ts" } },
        { type: "thinking", text: "第二段思考" },
        { type: "text", text: "最终结果前半段，" },
        { type: "text", text: "后半段。" }
      ]
    };

    const segments = actionTimelineSegments(merged);
    expect(segments.map((s) => s.type)).toEqual(["tool-call", "thinking", "text", "tool-call", "thinking", "text"]);

    const { process, trailing } = splitActionTimeline(segments);
    expect(process.map((s) => s.type)).toEqual(["tool-call", "thinking", "text", "tool-call", "thinking"]);
    expect(trailing).toEqual([{ type: "text", text: "最终结果前半段，后半段。" }]);
  });

  it("computes timeline stats, execution subsetting, durations, and tool labels/summaries", () => {
    const merged: RemoteChatMessage = {
      id: "a1",
      role: "assistant",
      timestamp: 1000,
      blocks: [
        { type: "thinking", text: "check" },
        { type: "tool-call", id: "tc1", name: "bash", arguments: { command: "npm test" } },
        { type: "tool-call", id: "tc2", name: "edit", arguments: { path: "apps/mobile/src/App.tsx", edits: [{ oldText: "a", newText: "b" }, { oldText: "c", newText: "d" }] } },
        { type: "text", text: "Done." }
      ]
    };
    const executions: RemoteToolExecution[] = [
      { id: "tc1", name: "bash", status: "done", startedAt: 1500, endedAt: 6100 },
      { id: "tc2", name: "edit", status: "error", startedAt: 6200, endedAt: 7000 }
    ];

    const subsetter = createMessageExecutionSubsetter();
    const [subset] = subsetter([merged], executions);
    expect(subset?.map((e) => e.id)).toEqual(["tc1", "tc2"]);

    const { process } = splitActionTimeline(actionTimelineSegments(merged));
    const stats = actionTimelineStats(process, subset!, false);
    expect(stats).toEqual({
      thinkingCount: 1,
      toolCount: 2,
      failedCount: 1,
      active: false,
      startedAt: 1500,
      completedAt: 7000
    });

    expect(formatProcessDuration(0, 733_000)).toBe("12 分 13 秒");
    expect(formatToolDuration(1500, 6100)).toBe("4.6s");
    expect(toolLabel("bash")).toBe("执行命令");
    expect(toolCallTargetSummary("edit", { path: "apps/mobile/src/App.tsx", edits: [{}, {}] })).toBe("…/src/App.tsx (2 处)");
    expect(toolCallTargetSummary("bash", { command: "git status --short" })).toBe("git status --short");
  });
});
