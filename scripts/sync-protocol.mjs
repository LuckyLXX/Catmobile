import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, "..");
const protocolSrcDir = resolve(rootDir, "packages", "protocol", "src");
const targetFile = resolve("D:\\Utools插件\\PiDesktop\\src\\shared\\remote-protocol.ts");

const SOURCES = ["domain.ts", "frames.ts", "patch.ts", "pairing.ts", "crypto.ts"];

function stripLocalImports(source) {
  return source
    .replace(/^import\s+(?:type\s+)?\{[\s\S]*?\}\s+from\s+["']\.\/[^"']+["'];?\r?\n?/gm, "")
    .replace(/^import\s+[\s\S]*?\s+from\s+["']\.\/[^"']+["'];?\r?\n?/gm, "")
    .trimStart();
}

function buildBundledProtocol() {
  const header = [
    "/**",
    " * AUTO-GENERATED from Catmobile/packages/protocol/src/*",
    " * Do NOT edit manually here; run `npm run sync:protocol` in d:\\Utools插件\\Catmobile.",
    " */",
    ""
  ].join("\n");

  const chunks = SOURCES.map((file) => {
    const raw = readFileSync(resolve(protocolSrcDir, file), "utf8");
    const stripped = stripLocalImports(raw);
    return `// ── ${file} ─────────────────────────────────────────────\n${stripped.trimEnd()}\n`;
  });

  return header + chunks.join("\n");
}

const checkOnly = process.argv.includes("--check");
const generated = buildBundledProtocol();

if (checkOnly) {
  if (!existsSync(targetFile)) {
    console.error(`Missing synced protocol target: ${targetFile}`);
    process.exit(1);
  }
  const existing = readFileSync(targetFile, "utf8");
  if (existing.replace(/\r\n/g, "\n") !== generated.replace(/\r\n/g, "\n")) {
    console.error("remote-protocol.ts is out of sync with Catmobile/packages/protocol! Run `npm run sync:protocol`.");
    process.exit(1);
  }
  console.log("sync:protocol:check OK");
} else {
  writeFileSync(targetFile, generated, "utf8");
  console.log(`Synced protocol -> ${targetFile}`);
}
