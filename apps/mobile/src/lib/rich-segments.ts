export type MobileRichSegment =
  | { type: "markdown"; content: string }
  | { type: "html"; content: string; source: "assistant-html" | "fragment"; closed: boolean };

const htmlBlockPattern =
  /^\s*<(?:style|div|section|article|aside|header|footer|table|details|figure|svg)\b/i;
const embeddedHtmlPattern =
  /\n\s*<(?:style|div|section|article|aside|header|footer|table|details|figure|svg)\b/i;
const epiloguePattern =
  /(总结|综上|以上就是|希望|祝你|如有|欢迎|随时|供你参考|希望对你|希望能|如果有|需要的话|如果还|麻烦|谢谢|感谢|辛苦|愉快|顺利|提问|哈|哦|呢|吧|哟)\s*[!?。！？~…]?\s*$/u;

function isFullHtmlDocument(text: string): boolean {
  return /^<!doctype\s/i.test(text) || /^<html\b/i.test(text) || /^<body\b/i.test(text);
}

function isFenceLine(line: string): { marker: string; info: string } | undefined {
  const match = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/.exec(line);
  return match ? { marker: match[1]!, info: match[2]!.trim() } : undefined;
}

function isClosingFence(line: string, marker: string): boolean {
  const trimmed = line.trim();
  const first = marker[0] ?? "";
  return (
    trimmed.length >= marker.length &&
    trimmed.startsWith(first) &&
    [...trimmed].every((character) => character === first)
  );
}

function findMatchingFenceEnd(raw: string, startIndex: number, marker: string): number {
  const openingLineEnd = raw.indexOf("\n", startIndex);
  if (openingLineEnd < 0) return -1;
  let lineStart = openingLineEnd + 1;
  while (lineStart < raw.length) {
    const lineEnd = raw.indexOf("\n", lineStart);
    const line = raw.slice(lineStart, lineEnd < 0 ? raw.length : lineEnd);
    if (isClosingFence(line, marker)) return lineEnd < 0 ? raw.length : lineEnd + 1;
    if (lineEnd < 0) break;
    lineStart = lineEnd + 1;
  }
  return -1;
}

function computeFenceSpans(raw: string): Array<readonly [number, number]> {
  const spans: Array<readonly [number, number]> = [];
  let index = 0;
  while (index < raw.length) {
    const lineEnd = raw.indexOf("\n", index);
    const next = lineEnd < 0 ? raw.length : lineEnd + 1;
    const atLineStart = index === 0 || raw[index - 1] === "\n";
    if (atLineStart) {
      const line = raw.slice(index, lineEnd < 0 ? raw.length : lineEnd);
      const opening = isFenceLine(line);
      if (opening) {
        const fenceEnd = findMatchingFenceEnd(raw, index, opening.marker);
        const end = fenceEnd < 0 ? raw.length : fenceEnd;
        spans.push([index, end]);
        index = end;
        continue;
      }
    }
    index = next;
  }
  return spans;
}

function offsetInsideSpans(spans: ReadonlyArray<readonly [number, number]>, offset: number): boolean {
  return spans.some(([start, end]) => offset >= start && offset < end);
}

function computeAssistantHtmlSpans(raw: string): Array<readonly [number, number]> {
  const fenceSpans = computeFenceSpans(raw);
  const lower = raw.toLowerCase();
  const openTag = "<assistant_html>";
  const closeTag = "</assistant_html>";
  const spans: Array<readonly [number, number]> = [];
  let cursor = 0;
  for (;;) {
    const start = lower.indexOf(openTag, cursor);
    if (start < 0) break;
    const lineStart = start === 0 ? 0 : raw.lastIndexOf("\n", start - 1) + 1;
    const atLineStart = /^[ \t]*$/u.test(raw.slice(lineStart, start));
    if (!atLineStart || offsetInsideSpans(fenceSpans, start)) {
      cursor = start + openTag.length;
      continue;
    }
    const closeIndex = lower.indexOf(closeTag, start + openTag.length);
    const end = closeIndex < 0 ? raw.length : closeIndex + closeTag.length;
    spans.push([start, end]);
    cursor = end;
  }
  return spans;
}

function escapeHtmlText(text: string): string {
  return text.replace(
    /[&<>"']/gu,
    (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character] ?? character
  );
}

function mergeTrailingEpilogue(segments: MobileRichSegment[], isStreaming = false): MobileRichSegment[] {
  if (isStreaming || segments.length < 2) return segments;
  const lastIndex = segments.length - 1;
  const previous = segments[lastIndex - 1];
  const last = segments[lastIndex];
  if (previous?.type !== "html" || previous.source !== "assistant-html" || last?.type !== "markdown") return segments;

  const trimmed = last.content.trim();
  if (
    !trimmed ||
    last.content.length > 160 ||
    /^#{1,6}\s|^\|.*\||^>\s|^```|^<|^\*{1,2}\[|^-\s|^\d+\.\s/mu.test(trimmed) ||
    !epiloguePattern.test(trimmed)
  ) {
    return segments;
  }
  const epilogue = `<div class="ai-epilogue">${escapeHtmlText(trimmed).replace(/\n/gu, "<br />")}</div>`;
  return [
    ...segments.slice(0, lastIndex - 1),
    { ...previous, content: `${previous.content.trimEnd()}\n${epilogue}` }
  ];
}

function mergeMarkdownSegments(segments: MobileRichSegment[]): MobileRichSegment[] {
  const merged: MobileRichSegment[] = [];
  let parts: string[] | null = null;
  let endsWithNewline = false;
  const flush = (): void => {
    if (parts === null) return;
    const index = merged.length - 1;
    const last = merged[index];
    if (last?.type === "markdown") merged[index] = { ...last, content: parts.join("") };
    parts = null;
  };
  for (const segment of segments) {
    if (segment.type === "markdown") {
      if (!segment.content.trim()) {
        if (parts !== null) {
          parts.push(segment.content);
          if (segment.content) endsWithNewline = segment.content.endsWith("\n");
        }
        continue;
      }
      if (parts !== null) {
        parts.push(endsWithNewline || segment.content.startsWith("\n") ? "" : "\n", segment.content);
        endsWithNewline = segment.content.endsWith("\n");
        continue;
      }
      merged.push({ ...segment });
      parts = [segment.content];
      endsWithNewline = segment.content.endsWith("\n");
      continue;
    }
    flush();
    merged.push(segment);
  }
  flush();
  return merged;
}

function fullDocumentToSegments(trimmed: string): MobileRichSegment[] {
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/iu.exec(trimmed);
  if (bodyMatch?.[1]?.trim()) {
    return [{ type: "html", content: bodyMatch[1].trim(), source: "fragment", closed: true }];
  }
  return [{ type: "markdown", content: `\`\`\`html\n${trimmed}\n\`\`\`` }];
}

function parseTextPart(text: string): MobileRichSegment[] {
  if (!text) return [];
  const normalized = text.replace(/\r\n?/gu, "\n");
  const trimmed = normalized.trim();
  if (!trimmed) return [{ type: "markdown", content: normalized }];

  if (isFullHtmlDocument(trimmed)) {
    return fullDocumentToSegments(trimmed);
  }

  if (htmlBlockPattern.test(trimmed)) {
    return [{ type: "html", content: trimmed, source: "fragment", closed: true }];
  }

  const embedded = embeddedHtmlPattern.exec(normalized);
  if (embedded && embedded.index !== undefined) {
    const before = normalized.slice(0, embedded.index);
    const after = normalized.slice(embedded.index).trim();
    const hasTrailingMarkdown = /\n[ \t]*\n[ \t]*(?:#{1,6}\s|[-*+]\s|\d+\.\s|>\s)/u.test(after);
    if (!hasTrailingMarkdown && !isFullHtmlDocument(after)) {
      return [
        ...(before.trim() ? [{ type: "markdown", content: before } satisfies MobileRichSegment] : []),
        { type: "html", content: after, source: "fragment", closed: true }
      ];
    }
  }

  return [{ type: "markdown", content: normalized }];
}

function splitAssistantHtml(text: string, isStreaming = false): MobileRichSegment[] {
  const segments: MobileRichSegment[] = [];
  const pattern = /<assistant_html>([\s\S]*?)(<\/assistant_html>|$)/giu;
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    if (start > cursor) segments.push(...parseTextPart(text.slice(cursor, start)));
    const content = match[1]?.trim();
    const closed = Boolean(match[2]);
    if (content) {
      if (isFullHtmlDocument(content)) {
        segments.push(...fullDocumentToSegments(content));
      } else {
        segments.push({ type: "html", content, source: "assistant-html", closed });
      }
    }
    cursor = start + match[0].length;
  }
  if (cursor < text.length) segments.push(...parseTextPart(text.slice(cursor)));
  return segments.length ? mergeTrailingEpilogue(segments, isStreaming) : parseTextPart(text);
}

function normalizeRichContent(text: string): string {
  const normalized = text.replace(/\r\n?/gu, "\n");
  const lines = normalized.split("\n");
  let activeFence: { marker: string } | undefined;
  let insideAssistantHtml = false;
  return lines
    .map((line) => {
      if (insideAssistantHtml) {
        if (/<\/assistant_html>/iu.test(line)) insideAssistantHtml = false;
        return line;
      }
      const fence = isFenceLine(line);
      if (!activeFence) {
        if (!fence) {
          if (/^[ \t]*<assistant_html>/iu.test(line)) {
            if (!/<\/assistant_html>/iu.test(line)) insideAssistantHtml = true;
            return line;
          }
          return line.replace(
            /^(\s*)(<\/?(?:div|section|article|table|ul|ol|blockquote|details|img)\b)/iu,
            "$2"
          );
        }
        activeFence = { marker: fence.marker };
        return line.trimStart();
      }
      if (isClosingFence(line, activeFence.marker)) {
        activeFence = undefined;
        return line.trimStart();
      }
      return line;
    })
    .join("\n");
}

export function parseMobileRichSegments(text: string, isStreaming = false): MobileRichSegment[] {
  const normalized = normalizeRichContent(text);
  const lines = normalized.split("\n");
  const bubbleSpans = computeAssistantHtmlSpans(normalized);
  const insideBubbleSpan = (offset: number): boolean => offsetInsideSpans(bubbleSpans, offset);

  const segments: MobileRichSegment[] = [];
  let markdownLines: string[] = [];
  let fence: { marker: string; info: string; lines: string[] } | undefined;

  function flushMarkdown(): void {
    if (!markdownLines.length) return;
    segments.push(...splitAssistantHtml(markdownLines.join("\n"), isStreaming));
    markdownLines = [];
  }

  function flushFence(): void {
    if (!fence) return;
    const opening = `${fence.marker}${fence.info}`;
    const closing = fence.marker[0]?.repeat(fence.marker.length) ?? "```";
    segments.push({ type: "markdown", content: `${opening}\n${fence.lines.join("\n")}\n${closing}` });
    fence = undefined;
  }

  let lineOffset = 0;
  for (const line of lines) {
    const lineStart = lineOffset;
    lineOffset += line.length + 1;
    if (!fence) {
      const opening = insideBubbleSpan(lineStart) ? undefined : isFenceLine(line);
      if (opening) {
        flushMarkdown();
        fence = { marker: opening.marker, info: opening.info, lines: [] };
      } else {
        markdownLines.push(line);
      }
      continue;
    }
    if (isClosingFence(line, fence.marker)) {
      flushFence();
    } else {
      fence.lines.push(line);
    }
  }
  if (fence) flushFence();
  flushMarkdown();
  return mergeTrailingEpilogue(mergeMarkdownSegments(segments), isStreaming);
}
