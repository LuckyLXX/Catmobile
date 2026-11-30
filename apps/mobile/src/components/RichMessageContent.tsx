import { isValidElement, memo, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import ReactMarkdown, { defaultUrlTransform, type Components, type UrlTransform } from "react-markdown";
import { fromHtml } from "hast-util-from-html";
import { sanitize, defaultSchema, type Schema } from "hast-util-sanitize";
import { toJsxRuntime, type Components as JsxComponents } from "hast-util-to-jsx-runtime";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { sanitizeRichHtmlTree } from "../lib/html-sanitize";
import { parseMobileRichSegments } from "../lib/rich-segments";

interface RichMessageContentProps {
  content: string;
  streaming?: boolean;
  messageKey: string;
  onHtmlAction?: (text: string) => void;
}

const svgPaintAttributes = [
  "fill", "stroke", "strokeWidth", "strokeLinecap", "strokeLinejoin",
  "strokeDasharray", "strokeDashoffset", "strokeOpacity", "fillOpacity",
  "fillRule", "clipRule", "opacity", "paintOrder", "colorInterpolation",
  "shapeRendering", "textRendering", "imageRendering", "isolation",
  "mixBlendMode", "vectorEffect", "markerStart", "markerMid", "markerEnd",
  "filter", "mask", "clipPath"
];

const svgGeometryAttributes = [
  "x", "y", "dx", "dy", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry",
  "width", "height", "points", "d", "transform", "textLength", "lengthAdjust",
  "pathLength", "rotate", "startOffset", "method", "spacing", "side",
  "markerWidth", "markerHeight", "markerUnits", "orient", "refX", "refY",
  "viewBox", "preserveAspectRatio", "patternUnits", "patternContentUnits",
  "patternTransform", "gradientUnits", "gradientTransform", "spreadMethod",
  "offset", "clipPathUnits", "filterUnits", "primitiveUnits"
];

const svgFontAttributes = [
  "fontFamily", "fontSize", "fontWeight", "fontStyle", "textAnchor",
  "dominantBaseline", "alignmentBaseline", "baselineShift",
  "letterSpacing", "wordSpacing", "textDecoration", "writingMode",
  "unicodeBidi", "direction"
];

const svgFilterAttributes = [
  "in", "in2", "result", "stdDeviation", "values", "type", "tableValues",
  "slope", "intercept", "amplitude", "exponent", "k1", "k2", "k3", "k4",
  "operator", "mode", "scale", "xChannelSelector", "yChannelSelector",
  "baseFrequency", "numOctaves", "seed", "stitchTiles", "edgeMode", "order",
  "divisor", "bias", "targetX", "targetY", "preserveAlpha", "azimuth",
  "elevation", "pointsAtX", "pointsAtY", "pointsAtZ", "specularExponent",
  "specularConstant", "limitingConeAngle", "surfaceScale", "diffuseConstant",
  "kernelUnitLength", "floodColor", "floodOpacity", "lightingColor",
  "colorInterpolationFilters", "href", "xLinkHref"
];

const svgAnimateAttributes = [
  "attributeName", "attributeType", "begin", "dur", "end", "repeatCount",
  "from", "to", "by", "calcMode", "additive", "accumulate", "restart",
  "rotate", "path", "keyPoints", "keyTimes", "keySplines"
];

const svgPaintAndGeometry = [...svgPaintAttributes, ...svgGeometryAttributes];
const filterPrimitiveTags = [
  "feBlend", "feColorMatrix", "feComponentTransfer", "feComposite",
  "feDiffuseLighting", "feDisplacementMap", "feDistantLight", "feDropShadow",
  "feFlood", "feFuncA", "feFuncB", "feFuncG", "feFuncR", "feGaussianBlur",
  "feImage", "feMerge", "feMergeNode", "feMorphology", "feOffset",
  "fePointLight", "feSpecularLighting", "feSpotLight", "feTile", "feTurbulence"
];
const animateTags = ["animate", "animateTransform", "animateMotion", "set"];

const safeClassName = /^[a-zA-Z0-9_:/.[\]%-]{1,96}$/u;
type AttributeDefinitions = NonNullable<Schema["attributes"]>[string];

function allowAnyClassName(entries: AttributeDefinitions | null | undefined): AttributeDefinitions {
  const kept = (entries ?? []).filter((entry) => !(Array.isArray(entry) && entry[0] === "className"));
  return [...kept, ["className", safeClassName]];
}

const richSanitizeSchema: Schema = {
  ...defaultSchema,
  clobber: ["ariaDescribedBy", "ariaLabelledBy", "name"],
  required: {},
  tagNames: [
    ...(defaultSchema.tagNames ?? []),
    "style", "script", "button", "canvas", "video", "audio", "figure",
    "figcaption", "header", "footer", "nav", "main", "aside", "article",
    "address", "form", "fieldset", "label", "select", "option", "optgroup",
    "textarea", "progress", "meter", "dialog", "output", "mark", "time",
    "small", "abbr", "dfn", "wbr",
    "svg", "g", "path", "circle", "ellipse", "rect", "line", "polyline",
    "polygon", "defs", "linearGradient", "radialGradient", "stop", "filter",
    ...filterPrimitiveTags,
    "mask", "clipPath", "use", "symbol", "text", "tspan", "textPath",
    "marker", "pattern", "image",
    ...animateTags,
    "title", "desc"
  ],
  protocols: {
    ...defaultSchema.protocols,
    src: [...(defaultSchema.protocols?.src ?? []), "data"]
  },
  attributes: {
    ...defaultSchema.attributes,
    a: allowAnyClassName(defaultSchema.attributes?.a),
    code: allowAnyClassName(defaultSchema.attributes?.code),
    h2: allowAnyClassName(defaultSchema.attributes?.h2),
    li: allowAnyClassName(defaultSchema.attributes?.li),
    ol: allowAnyClassName(defaultSchema.attributes?.ol),
    ul: allowAnyClassName(defaultSchema.attributes?.ul),
    section: allowAnyClassName(defaultSchema.attributes?.section),
    script: ["type", "dataScriptSource"],
    svg: [
      "viewBox", "width", "height", "xmlns", "role", "ariaLabel", "preserveAspectRatio",
      "clipPath", "mask", "filter", ...svgPaintAttributes,
      ...svgGeometryAttributes.filter((name) => name !== "points" && name !== "d"),
      ...svgFontAttributes
    ],
    g: svgPaintAndGeometry,
    path: [...svgPaintAndGeometry, "d"],
    circle: [...svgPaintAndGeometry, "cx", "cy", "r"],
    ellipse: [...svgPaintAndGeometry, "cx", "cy", "rx", "ry"],
    rect: [...svgPaintAndGeometry, "x", "y", "width", "height", "rx", "ry"],
    line: [...svgPaintAndGeometry, "x1", "y1", "x2", "y2"],
    polyline: svgPaintAndGeometry,
    polygon: svgPaintAndGeometry,
    defs: ["id"],
    linearGradient: ["id", "x1", "y1", "x2", "y2", "gradientUnits", "gradientTransform", "spreadMethod", "href", "xLinkHref"],
    radialGradient: ["id", "cx", "cy", "r", "fx", "fy", "fr", "gradientUnits", "gradientTransform", "spreadMethod", "href", "xLinkHref"],
    stop: ["offset", "stopColor", "stopOpacity"],
    filter: ["id", "x", "y", "width", "height", "filterUnits", "primitiveUnits", "colorInterpolationFilters"],
    mask: ["id", "x", "y", "width", "height", "maskUnits", "maskContentUnits"],
    clipPath: ["id", "clipPathUnits"],
    marker: ["id", ...svgPaintAndGeometry.filter((name) => name !== "width" && name !== "height"), "viewBox", "preserveAspectRatio"],
    pattern: ["id", ...svgGeometryAttributes, "href", "xLinkHref"],
    use: ["id", "href", "xLinkHref", "x", "y", "width", "height", "transform", ...svgPaintAttributes],
    symbol: ["id", "viewBox", "preserveAspectRatio", "x", "y", "width", "height"],
    image: ["id", "href", "xLinkHref", "x", "y", "width", "height", "preserveAspectRatio", "crossOrigin", "decoding"],
    text: [...svgPaintAndGeometry, ...svgFontAttributes, "content"],
    tspan: [...svgPaintAndGeometry, ...svgFontAttributes],
    textPath: [...svgPaintAndGeometry, ...svgFontAttributes, "startOffset", "method", "spacing", "side", "href", "xLinkHref"],
    title: ["id"],
    desc: ["id"],
    video: ["src", "controls", "autoplay", "muted", "loop", "playsInline", "preload", "poster", "width", "height"],
    audio: ["src", "controls", "autoplay", "muted", "loop", "preload"],
    source: ["src", "type", "media", "srcSet"],
    canvas: ["width", "height"],
    input: ["type", "value", "checked", "disabled", "readOnly", "min", "max", "step", "placeholder", "name", "required", "maxLength", "minLength", "pattern", "ariaLabel"],
    button: ["type", "disabled", "name", "value", "form", "formAction"],
    progress: ["max", "value"],
    meter: ["min", "max", "value", "low", "high", "optimum"],
    select: ["multiple", "size", "name", "disabled", "required"],
    option: ["value", "selected", "disabled", "label"],
    optgroup: ["label", "disabled"],
    textarea: ["rows", "cols", "maxLength", "placeholder", "readOnly", "required", "name", "disabled"],
    dialog: ["open"],
    ...Object.fromEntries(filterPrimitiveTags.map((tag) => [tag, [...svgFilterAttributes, ...svgPaintAttributes, ...svgGeometryAttributes]])),
    ...Object.fromEntries(animateTags.map((tag) => [tag, [...svgAnimateAttributes, ...svgPaintAttributes, ...svgGeometryAttributes, "href", "xLinkHref"]])),
    "*": [
      ...(defaultSchema.attributes?.["*"] ?? []),
      ["className", safeClassName],
      ["style", /^[^<>]{0,5000}$/u],
      ["dataSend", /^[^<>]{0,500}$/u],
      ["dataPrompt", /^[^<>]{0,500}$/u],
      ["dataMessage", /^[^<>]{0,500}$/u]
    ]
  }
};

const richUrlTransform: UrlTransform = (url, key) => {
  if (key === "src" && /^data:image\/(?:png|gif|jpe?g|webp|svg\+xml);/iu.test(url)) return url;
  return defaultUrlTransform(url);
};

function htmlBubbleScopeClass(prefix: string): string {
  let hash = 2166136261;
  for (const character of prefix) {
    hash ^= character.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 16777619);
  }
  return `html-bubble-scope-${(hash >>> 0).toString(36)}`;
}

function explicitHtmlAction(props: Record<string, unknown>): string {
  for (const key of ["data-send", "data-prompt", "data-message"]) {
    const value = props[key];
    if (typeof value === "string" && value.trim()) return value.trim().slice(0, 500);
  }
  return "";
}

function createMobileComponents(htmlBubble: boolean, onHtmlAction?: (text: string) => void): Components {
  return {
    a(props) {
      const { node: _node, href, children, ...rest } = props as Record<string, unknown> & {
        node?: unknown;
        href?: string;
        children?: ReactNode;
      };
      return (
        <a {...rest} href={href} target="_blank" rel="noreferrer">
          {children}
        </a>
      );
    },
    input(props) {
      const { node: _node, type, checked, disabled, value, defaultValue, defaultChecked, ...rest } = props as Record<string, unknown>;
      if (!htmlBubble && type === "checkbox") {
        return <input type="checkbox" checked={Boolean(checked)} disabled={Boolean(disabled)} readOnly />;
      }
      return (
        <input
          {...rest}
          type={typeof type === "string" ? type : undefined}
          disabled={Boolean(disabled) || undefined}
          defaultValue={
            typeof defaultValue === "string" || typeof defaultValue === "number"
              ? defaultValue
              : typeof value === "string" || typeof value === "number"
                ? value
                : undefined
          }
          defaultChecked={
            typeof defaultChecked === "boolean"
              ? defaultChecked
              : typeof checked === "boolean"
                ? checked
                : undefined
          }
        />
      );
    },
    button(props) {
      const { children, className, node: _node, ...buttonProps } = props as Record<string, unknown> & {
        children?: ReactNode;
        className?: string;
        node?: unknown;
      };
      const action = explicitHtmlAction(buttonProps);
      const classes = [typeof className === "string" ? className : "", action ? "html-action-button" : ""]
        .filter(Boolean)
        .join(" ");
      return (
        <button
          {...buttonProps}
          className={classes || undefined}
          type="button"
          onClick={action && onHtmlAction ? () => onHtmlAction(action) : undefined}
        >
          {children}
        </button>
      );
    },
    script(props) {
      const { node: _node, ...scriptProps } = props as Record<string, unknown> & { node?: unknown };
      if (!isValidElement(scriptProps.children) && typeof scriptProps.children !== "string") {
        return <script {...(scriptProps as Record<string, unknown>)} />;
      }
      return <script {...(scriptProps as Record<string, unknown>)} />;
    }
  };
}

interface ScopedBubbleDocument {
  body: HTMLElement;
  documentElement: HTMLElement;
  head: HTMLElement;
  createElement(tagName: string): HTMLElement;
  createElementNS(namespaceURI: string | null, qualifiedName: string): Element;
  createTextNode(value: string): Text;
  querySelector(selector: string): Element | null;
  querySelectorAll(selector: string): NodeListOf<Element>;
  getElementById(id: string): Element | null;
  addEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions): void;
}

interface ScopedBubbleWindow {
  document: ScopedBubbleDocument;
  container: HTMLElement;
  devicePixelRatio: number;
  getComputedStyle(element: Element, pseudoElement?: string | null): CSSStyleDeclaration;
  ResizeObserver: typeof ResizeObserver | undefined;
  requestAnimationFrame(callback: FrameRequestCallback): number;
  cancelAnimationFrame(id: number): void;
  setTimeout(callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]): number;
  clearTimeout(id: number): void;
  setInterval(callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]): number;
  clearInterval(id: number): void;
  addEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions): void;
  dispatchEvent(event: Event): boolean;
}

interface BubbleRuntime {
  destroyed: boolean;
  timers: Set<number>;
  intervals: Set<number>;
  rafs: Set<number>;
  observers: Set<ResizeObserver>;
  listeners: Array<{ target: EventTarget; type: string; listener: EventListenerOrEventListenerObject; options?: boolean | AddEventListenerOptions }>;
  scopedDocument: ScopedBubbleDocument;
  scopedWindow: ScopedBubbleWindow;
  requestAnimationFrame(callback: FrameRequestCallback): number;
  cancelAnimationFrame(id: number): void;
  setTimeout(callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]): number;
  clearTimeout(id: number): void;
  setInterval(callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]): number;
  clearInterval(id: number): void;
}

const BUBBLE_SHADOWED_GLOBALS = [
  "globalThis", "self", "top", "parent", "frames", "location", "history",
  "navigator", "localStorage", "sessionStorage", "indexedDB", "caches",
  "fetch", "XMLHttpRequest", "WebSocket", "EventSource", "process", "require",
  "open", "alert", "confirm", "prompt"
] as const;

function createBubbleRuntime(scope: HTMLElement): BubbleRuntime {
  const runtimeState = {
    destroyed: false,
    timers: new Set<number>(),
    intervals: new Set<number>(),
    rafs: new Set<number>(),
    observers: new Set<ResizeObserver>(),
    listeners: [] as BubbleRuntime["listeners"]
  };
  const runtime = runtimeState as unknown as BubbleRuntime;
  const trackListener = (target: EventTarget, type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): void => {
    target.addEventListener(type, listener, options);
    runtime.listeners.push({ target, type, listener, options });
  };
  const ScopedResizeObserver = typeof ResizeObserver === "function"
    ? class extends ResizeObserver {
        constructor(callback: ResizeObserverCallback) {
          super((entries, observer) => {
            if (!runtime.destroyed) callback(entries, observer);
          });
          runtime.observers.add(this);
        }
        override disconnect(): void {
          runtime.observers.delete(this);
          super.disconnect();
        }
      }
    : undefined;

  const scopedDocument: ScopedBubbleDocument = {
    body: scope,
    documentElement: scope,
    head: scope,
    createElement: (tagName: string) => document.createElement(tagName),
    createElementNS: (namespaceURI: string | null, qualifiedName: string) => document.createElementNS(namespaceURI, qualifiedName),
    createTextNode: (value: string) => document.createTextNode(value),
    querySelector: (selector: string) => scope.querySelector(selector),
    querySelectorAll: (selector: string) => scope.querySelectorAll(selector),
    getElementById: (id: string) => {
      const escaped = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(id) : id.replace(/[^a-zA-Z0-9_-]/gu, "\\$&");
      return scope.querySelector(`#${escaped}`);
    },
    addEventListener: (type, listener, options) => trackListener(scope, type, listener, options),
    removeEventListener: (type, listener, options) => scope.removeEventListener(type, listener, options)
  };

  const scopedWindow = {
    document: scopedDocument,
    container: scope,
    devicePixelRatio: typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1,
    getComputedStyle: (element: Element, pseudoElement?: string | null) => window.getComputedStyle(element, pseudoElement),
    ResizeObserver: ScopedResizeObserver,
    dispatchEvent: (event: Event) => scope.dispatchEvent(event)
  } as ScopedBubbleWindow;

  const requestAnimationFrame = (callback: FrameRequestCallback): number => {
    if (runtime.destroyed) return 0;
    const id = window.requestAnimationFrame((ts) => {
      runtime.rafs.delete(id);
      if (!runtime.destroyed) callback(ts);
    });
    runtime.rafs.add(id);
    return id;
  };
  const cancelAnimationFrame = (id: number): void => {
    runtime.rafs.delete(id);
    window.cancelAnimationFrame(id);
  };
  const setTimeoutScoped = (callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]): number => {
    if (runtime.destroyed) return 0;
    const id = window.setTimeout(() => {
      runtime.timers.delete(id);
      if (!runtime.destroyed) callback(...args);
    }, delay);
    runtime.timers.add(id);
    return id;
  };
  const clearTimeoutScoped = (id: number): void => {
    runtime.timers.delete(id);
    window.clearTimeout(id);
  };
  const setIntervalScoped = (callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]): number => {
    if (runtime.destroyed) return 0;
    const id = window.setInterval(() => {
      if (!runtime.destroyed) callback(...args);
    }, delay);
    runtime.intervals.add(id);
    return id;
  };
  const clearIntervalScoped = (id: number): void => {
    runtime.intervals.delete(id);
    window.clearInterval(id);
  };

  Object.assign(scopedWindow, {
    requestAnimationFrame,
    cancelAnimationFrame,
    setTimeout: setTimeoutScoped,
    clearTimeout: clearTimeoutScoped,
    setInterval: setIntervalScoped,
    clearInterval: clearIntervalScoped,
    addEventListener: scopedDocument.addEventListener,
    removeEventListener: scopedDocument.removeEventListener
  });

  return Object.assign(runtime, {
    scopedDocument,
    scopedWindow,
    requestAnimationFrame,
    cancelAnimationFrame,
    setTimeout: setTimeoutScoped,
    clearTimeout: clearTimeoutScoped,
    setInterval: setIntervalScoped,
    clearInterval: clearIntervalScoped
  });
}

function destroyBubbleRuntime(runtime: BubbleRuntime | undefined): void {
  if (!runtime || runtime.destroyed) return;
  runtime.destroyed = true;
  runtime.timers.forEach((id) => window.clearTimeout(id));
  runtime.intervals.forEach((id) => window.clearInterval(id));
  runtime.rafs.forEach((id) => window.cancelAnimationFrame(id));
  runtime.observers.forEach((observer) => observer.disconnect());
  runtime.listeners.forEach(({ target, type, listener, options }) => target.removeEventListener(type, listener, options));
  runtime.timers.clear();
  runtime.intervals.clear();
  runtime.rafs.clear();
  runtime.observers.clear();
  runtime.listeners = [];
}

function renderAssistantHtml(content: string, components: Components, scopeSelector: string, allowBubbleScripts: boolean): ReactNode {
  const tree = fromHtml(content, { fragment: true });
  sanitizeRichHtmlTree({ allowStyleTags: true, allowBubbleScripts, scopeSelector })(tree);
  const sanitizedTree = sanitize(tree, richSanitizeSchema);
  return toJsxRuntime(sanitizedTree, {
    Fragment,
    jsx,
    jsxs,
    components: components as unknown as JsxComponents,
    ignoreInvalidStyle: true,
    passKeys: true,
    passNode: true
  }) as ReactNode;
}

const DynamicHtmlBubble = memo(function DynamicHtmlBubble({
  content,
  closed,
  streaming,
  scopeKey,
  onHtmlAction
}: {
  content: string;
  closed: boolean;
  streaming: boolean;
  scopeKey: string;
  onHtmlAction?: (text: string) => void;
}) {
  const scopeRef = useRef<HTMLDivElement | null>(null);
  const runtimeRef = useRef<BubbleRuntime | undefined>(undefined);
  const sourceKeyRef = useRef("");
  const [scriptError, setScriptError] = useState("");
  const scopeClass = htmlBubbleScopeClass(scopeKey);
  const scopeSelector = `.${scopeClass}`;
  const components = useMemo(() => createMobileComponents(true, onHtmlAction), [onHtmlAction]);
  const renderedContent = useMemo(
    () => renderAssistantHtml(content, components, scopeSelector, closed),
    [closed, components, content, scopeSelector]
  );

  useEffect(() => {
    const scope = scopeRef.current;
    if (!scope || !closed || streaming) return;
    const scripts = Array.from(scope.querySelectorAll<HTMLScriptElement>('script[type="application/x-pidesktop-bubble-script"]'));
    const sourceKey = scripts.map((script) => script.dataset.scriptSource ?? "").join("\n---\n");
    if (!sourceKey || sourceKey === sourceKeyRef.current) return;
    destroyBubbleRuntime(runtimeRef.current);
    sourceKeyRef.current = sourceKey;
    setScriptError("");
    const runtime = createBubbleRuntime(scope);
    runtimeRef.current = runtime;
    const errors: string[] = [];
    for (const script of scripts) {
      const source = script.dataset.scriptSource ?? "";
      try {
        const execute = new Function(
          "container",
          "document",
          "window",
          "requestAnimationFrame",
          "cancelAnimationFrame",
          "setTimeout",
          "clearTimeout",
          "setInterval",
          "clearInterval",
          "getComputedStyle",
          "ResizeObserver",
          ...BUBBLE_SHADOWED_GLOBALS,
          `"use strict";\n{\n${source}\n}`
        );
        execute(
          scope,
          runtime.scopedDocument,
          runtime.scopedWindow,
          runtime.requestAnimationFrame,
          runtime.cancelAnimationFrame,
          runtime.setTimeout,
          runtime.clearTimeout,
          runtime.setInterval,
          runtime.clearInterval,
          runtime.scopedWindow.getComputedStyle,
          runtime.scopedWindow.ResizeObserver
        );
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
    if (errors.length > 0) setScriptError(errors.join("\n"));
  }, [closed, content, streaming]);

  useEffect(() => {
    if (typeof MutationObserver === "undefined" || typeof document === "undefined") return;
    const observer = new MutationObserver(() => {
      const runtime = runtimeRef.current;
      if (!runtime || runtime.destroyed) return;
      const dark = document.documentElement.dataset.theme !== "light";
      try {
        runtime.scopedWindow.dispatchEvent(new CustomEvent("themechange", { detail: { dark } }));
      } catch {
        // ignore
      }
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => () => destroyBubbleRuntime(runtimeRef.current), []);

  return (
    <div ref={scopeRef} className={`html-bubble ${scopeClass}`}>
      {renderedContent}
      {scriptError ? (
        <details className="bubble-script-error">
          <summary>气泡交互脚本运行异常（静态内容不受影响）</summary>
          <pre>{scriptError}</pre>
        </details>
      ) : null}
    </div>
  );
});

const MarkdownBlock = memo(function MarkdownBlock({
  content,
  htmlBubble,
  scopeKey,
  onHtmlAction
}: {
  content: string;
  htmlBubble: boolean;
  scopeKey: string;
  onHtmlAction?: (text: string) => void;
}) {
  const scopeClass = htmlBubble ? htmlBubbleScopeClass(scopeKey) : "";
  const scopeSelector = scopeClass ? `.${scopeClass}` : "";
  const components = useMemo(() => createMobileComponents(htmlBubble, onHtmlAction), [htmlBubble, onHtmlAction]);
  const remarkPlugins = useMemo<NonNullable<ComponentProps<typeof ReactMarkdown>["remarkPlugins"]>>(
    () => [remarkGfm],
    []
  );
  const rehypePlugins = useMemo<NonNullable<ComponentProps<typeof ReactMarkdown>["rehypePlugins"]>>(
    () => [rehypeRaw, [sanitizeRichHtmlTree, { allowStyleTags: htmlBubble, scopeSelector }], [rehypeSanitize, richSanitizeSchema]],
    [htmlBubble, scopeSelector]
  );

  return (
    <div className={htmlBubble ? `html-bubble ${scopeClass}` : "prose"}>
      <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components} urlTransform={richUrlTransform}>
        {content}
      </ReactMarkdown>
    </div>
  );
});

export const RichMessageContent = memo(function RichMessageContent({
  content,
  streaming = false,
  messageKey,
  onHtmlAction
}: RichMessageContentProps) {
  const segments = useMemo(() => parseMobileRichSegments(content, streaming), [content, streaming]);

  return (
    <div className="rich-message">
      {segments.map((segment, index) => {
        const key = `${messageKey}-${index}`;
        if (segment.type === "html" && segment.source === "assistant-html") {
          return (
            <DynamicHtmlBubble
              key={key}
              content={segment.content}
              closed={segment.closed}
              streaming={streaming}
              scopeKey={key}
              onHtmlAction={onHtmlAction}
            />
          );
        }
        return (
          <MarkdownBlock
            key={key}
            content={segment.content}
            htmlBubble={segment.type === "html"}
            scopeKey={key}
            onHtmlAction={onHtmlAction}
          />
        );
      })}
    </div>
  );
});
