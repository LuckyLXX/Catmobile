// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { RichMessageContent } from "./RichMessageContent";

describe("RichMessageContent", () => {
  it("renders <assistant_html> Div bubbles with scoped CSS, safe DOM, and interactive data-send buttons", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const onHtmlAction = vi.fn();

    const content = [
      "<assistant_html>",
      "<style>.badge-card { padding: 10px; border-radius: 8px; }</style>",
      `<div class="badge-card"><h3>构建报告</h3><button type="button" data-send="继续部署到测试环境">一键部署</button></div>`,
      "</assistant_html>"
    ].join("\n");

    const root = createRoot(container);
    await act(async () => {
      root.render(
        <RichMessageContent content={content} messageKey="m1" onHtmlAction={onHtmlAction} />
      );
    });

    expect(container.textContent).not.toContain("<assistant_html>");
    expect(container.textContent).not.toContain("<div class=");
    expect(container.querySelector(".html-bubble")).not.toBeNull();
    expect(container.querySelector(".badge-card")?.textContent).toContain("构建报告");
    const styleText = container.querySelector("style")?.textContent ?? "";
    expect(styleText).toContain(".html-bubble-scope-");
    expect(styleText).toContain(".badge-card");

    const actionBtn = container.querySelector<HTMLButtonElement>("button[data-send]");
    expect(actionBtn).not.toBeNull();
    expect(actionBtn?.className).toContain("html-action-button");

    await act(async () => {
      actionBtn?.click();
    });
    expect(onHtmlAction).toHaveBeenCalledWith("继续部署到测试环境");

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it("renders standard markdown without losing fenced HTML code blocks", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);

    const md = [
      "### 普通标题",
      "",
      "```html",
      "<assistant_html><div>示例源码</div></assistant_html>",
      "```"
    ].join("\n");

    const root = createRoot(container);
    await act(async () => {
      root.render(<RichMessageContent content={md} messageKey="m2" />);
    });

    expect(container.querySelector(".prose h3")?.textContent).toBe("普通标题");
    expect(container.querySelector(".html-bubble")).toBeNull();
    expect(container.querySelector("pre code")?.textContent).toContain("<assistant_html>");

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });
});
