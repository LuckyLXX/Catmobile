// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { RemoteToolExecution } from "@catmobile/protocol";
import { ActionTimeline } from "./ActionTimeline";
import { groupAssistantMessages } from "../lib/chat-timeline";

describe("ActionTimeline", () => {
  it("folds completed thinking, tool calls, and intermediate text in exact order above the final output", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);

    const [grouped] = groupAssistantMessages([
      {
        id: "m1",
        role: "assistant",
        timestamp: 1000,
        blocks: [
          { type: "tool-call", id: "t1", name: "bash", arguments: { command: "gh run view 47727555080" } },
          { type: "thinking", text: "CI 成功。查看日志中测试数与 verify-package 结果。" }
        ]
      },
      {
        id: "m2",
        role: "assistant",
        timestamp: 12_000,
        blocks: [
          { type: "text", text: "CI 全绿，下载产物核验：" },
          { type: "tool-call", id: "t2", name: "bash", arguments: { command: "gh release view v2.6.0" } },
          { type: "thinking", text: "产物校验一致，准备输出总结。" },
          { type: "text", text: "v2.6.0 已发布并安装完毕。" }
        ]
      }
    ]);

    const executions: RemoteToolExecution[] = [
      { id: "t1", name: "bash", status: "done", startedAt: 1000, endedAt: 5600, output: "run ok" },
      { id: "t2", name: "bash", status: "done", startedAt: 12_500, endedAt: 13_800, output: "v2.6.0" }
    ];

    const root = createRoot(container);
    await act(async () => {
      root.render(<ActionTimeline message={grouped!} executions={executions} turnActive={false} />);
    });

    const timeline = container.querySelector<HTMLDetailsElement>(".action-timeline");
    expect(timeline).not.toBeNull();
    // Completed turn is folded by default
    expect(timeline?.open).toBe(false);
    // Header shows elapsed + counts
    const summaryText = timeline?.querySelector(".action-timeline-summary")?.textContent ?? "";
    expect(summaryText).toContain("已处理 13 秒");
    expect(summaryText).toContain("2 段思考");
    expect(summaryText).toContain("2 次工具调用");

    // Final output is visible outside the folded details while intermediate process text is hidden
    expect(container.textContent).toContain("v2.6.0 已发布并安装完毕。");
    expect(container.querySelector(".action-timeline-body")).toBeNull();

    // Expanding reveals nodes in exact chronological order: tool-call -> thinking -> text -> tool-call -> thinking
    const summary = timeline!.querySelector<HTMLElement>(".action-timeline-summary")!;
    await act(async () => {
      summary.click();
    });
    expect(timeline?.open).toBe(true);
    const nodes = [...container.querySelectorAll<HTMLElement>(".action-timeline-node")];
    expect(nodes.map((n) => n.dataset.nodeKind)).toEqual([
      "tool-call",
      "thinking",
      "text",
      "tool-call",
      "thinking"
    ]);
    expect(nodes[0]?.textContent).toContain("执行命令");
    expect(nodes[0]?.textContent).toContain("gh run view 47727555080");
    expect(nodes[0]?.textContent).toContain("已运行 · 4.6s");
    expect(nodes[1]?.textContent).toContain("CI 成功。查看日志中测试数与 verify-package 结果。");
    expect(nodes[2]?.textContent).toContain("CI 全绿，下载产物核验：");

    // Clicking a tool call expands its arguments & output
    const firstToolSummary = nodes[0]!.querySelector<HTMLElement>(".action-timeline-call-summary")!;
    await act(async () => {
      firstToolSummary.click();
    });
    expect(nodes[0]?.textContent).toContain("调用指令");
    expect(nodes[0]?.textContent).toContain("run ok");

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it("expands while active, supports killing running command, and auto-folds once the turn completes", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const onKill = vi.fn();

    const activeMessage = {
      id: "m-live",
      role: "assistant" as const,
      timestamp: 1000,
      streaming: true,
      blocks: [
        { type: "thinking" as const, text: "先跑测试" },
        { type: "tool-call" as const, id: "t-run", name: "bash", arguments: { command: "npm test" } }
      ]
    };
    const runningExec: RemoteToolExecution[] = [
      { id: "t-run", name: "bash", status: "running", startedAt: 1000, killable: true }
    ];

    const root = createRoot(container);
    await act(async () => {
      root.render(
        <ActionTimeline
          message={activeMessage}
          executions={runningExec}
          turnActive={true}
          onKillExecution={onKill}
        />
      );
    });

    const timeline = container.querySelector<HTMLDetailsElement>(".action-timeline");
    expect(timeline?.open).toBe(true);
    expect(timeline?.querySelector(".action-timeline-summary")?.textContent).toContain("正在处理");

    const killBtn = container.querySelector<HTMLButtonElement>(".btn-kill-mini");
    expect(killBtn?.textContent).toBe("停止命令");
    await act(async () => {
      killBtn?.click();
    });
    expect(onKill).toHaveBeenCalledWith("t-run");

    // Complete the turn with final output -> should auto-fold
    const finishedMessage = {
      ...activeMessage,
      streaming: false,
      blocks: [
        ...activeMessage.blocks,
        { type: "text" as const, text: "全部测试通过。" }
      ]
    };
    const doneExec: RemoteToolExecution[] = [
      { id: "t-run", name: "bash", status: "done", startedAt: 1000, endedAt: 4200, output: "ok" }
    ];

    await act(async () => {
      root.render(
        <ActionTimeline
          message={finishedMessage}
          executions={doneExec}
          turnActive={false}
          onKillExecution={onKill}
        />
      );
    });

    expect(timeline?.open).toBe(false);
    expect(container.textContent).toContain("全部测试通过。");

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });
});
