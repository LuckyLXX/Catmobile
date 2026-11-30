// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { fromHtml } from "hast-util-from-html";
import { sanitizeRichHtmlTree, sanitizeStyleDeclarations, sanitizeStyleTagCss } from "./html-sanitize";

describe("html-sanitize (mobile Div 气泡)", () => {
  it("keeps safe inline styles and strips unsafe URL/CSS injections", () => {
    expect(sanitizeStyleDeclarations("color: var(--accent); padding: 8px; background: url(javascript:alert(1))")).toBe(
      "color: var(--accent); padding: 8px"
    );
    expect(sanitizeStyleDeclarations("--card-bg: #111114; border: 1px solid var(--border)")).toBe(
      "--card-bg: #111114; border: 1px solid var(--border)"
    );
    expect(sanitizeStyleDeclarations("background: expression(alert(1))")).toBe("");
  });

  it("scopes <style> selectors to the bubble class", () => {
    const scoped = sanitizeStyleTagCss(
      `.card { padding: 12px; border-radius: 10px; }\nbody { color: red; }`,
      ".html-bubble-scope-abc"
    );
    expect(scoped).toContain(".html-bubble-scope-abc .card");
    expect(scoped).toContain(".html-bubble-scope-abc { color: red");
    expect(scoped).not.toMatch(/(^|\s)body\s*\{/);
  });

  it("strips dangerous tags/handlers while preserving safe bubble scripts when allowed", () => {
    const html = `
      <div>
        <iframe src="https://evil.com"></iframe>
        <a href="javascript:alert(1)" onclick="alert(2)">bad</a>
        <a href="https://example.com">ok</a>
        <script>const count = 1; container.dataset.ready = String(count);</script>
        <script>fetch("https://evil.com");</script>
      </div>
    `;
    const tree = fromHtml(html, { fragment: true });
    sanitizeRichHtmlTree({ allowStyleTags: true, allowBubbleScripts: true, scopeSelector: ".s1" })(tree);

    const serialized = JSON.stringify(tree);
    expect(serialized).not.toContain("iframe");
    expect(serialized).not.toContain("onclick");
    expect(serialized).not.toContain("javascript:alert");
    expect(serialized).toContain("https://example.com");
    expect(serialized).toContain("application/x-pidesktop-bubble-script");
    expect(serialized).not.toContain("evil.com");
  });
});
