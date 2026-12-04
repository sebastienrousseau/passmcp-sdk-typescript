// SPDX-FileCopyrightText: 2026 Sebastien Rousseau <sebastienrousseau@users.noreply.github.com>
// SPDX-License-Identifier: Apache-2.0

import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = resolve(import.meta.dirname, "..");
const SRC_DIR = join(ROOT, "src");
const DIST_DIR = join(ROOT, "dist");

rmSync(DIST_DIR, { recursive: true, force: true });
mkdirSync(DIST_DIR, { recursive: true });

const entries = readdirSync(SRC_DIR).filter((name) => name.endsWith(".ts"));
for (const entry of entries) {
  const source = readFileSync(join(SRC_DIR, entry), "utf8");
  const stripped = stripTypeScriptTypes(source, { mode: "strip" });
  const rewritten = stripped.replace(/(from\s+["']\.\/[^"']+)\.ts(["'])/g, "$1.js$2");
  const outName = entry.replace(/\.ts$/, ".js");
  writeFileSync(join(DIST_DIR, outName), rewritten, "utf8");
}

// Type declarations for consumers, from tsc (tsconfig.build.json), with
// the same .ts -> .js specifier rewrite as the modules.
const tsc = spawnSync("npx", ["--no-install", "tsc", "--project", join(ROOT, "tsconfig.build.json")], {
  stdio: "inherit",
});
if (tsc.status !== 0) {
  process.exit(tsc.status ?? 1);
}
for (const name of readdirSync(DIST_DIR).filter((n) => n.endsWith(".d.ts"))) {
  const decl = readFileSync(join(DIST_DIR, name), "utf8");
  writeFileSync(join(DIST_DIR, name), decl.replace(/(from\s+["']\.\/[^"']+)\.ts(["'])/g, "$1.js$2"));
}

await import(pathToFileURL(join(DIST_DIR, "index.js")).href);
console.log(`build: emitted ${entries.length} ESM modules and their declarations to dist/`);
