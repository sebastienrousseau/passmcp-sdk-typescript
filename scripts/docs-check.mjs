// SPDX-FileCopyrightText: 2026 Sebastien Rousseau <sebastienrousseau@users.noreply.github.com>
// SPDX-License-Identifier: Apache-2.0

// docs-check fails when a public symbol in src/ has no TSDoc comment: every
// top-level export (function, class, interface, type, const, enum) and every
// public member of an exported class (constructor, method, property). A
// symbol is documented when the line above it closes a /** ... */ block.
// src/index.ts only re-exports, so it is skipped.

import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const SRC = resolve(import.meta.dirname, "..", "src");
const TOP = /^export (?:declare )?(?:async )?(?:abstract )?(?:function|class|interface|type|const|let|enum)\s+([\w$]+)/;
const MEMBER = /^ {2}(?:static |async |readonly |get |set |override )*(constructor|[A-Za-z_$][\w$]*)\s*[(<:=?!]/;

function documented(lines, i) {
  let j = i - 1;
  while (j >= 0 && /^\s*@/.test(lines[j])) j -= 1;
  if (j < 0) return false;
  if (/^\s*\/\*\*.*\*\/\s*$/.test(lines[j])) return true;
  return /^\s*\*\/\s*$/.test(lines[j]) && blockOpens(lines, j);
}

function blockOpens(lines, end) {
  for (let k = end; k >= 0; k -= 1) {
    if (/^\s*\/\*\*/.test(lines[k])) return true;
    if (/^\s*\/\*(?!\*)/.test(lines[k]) || !/^\s*(\*|\/\*\*)/.test(lines[k])) return false;
  }
  return false;
}

function missingIn(file) {
  const lines = readFileSync(join(SRC, file), "utf8").split("\n");
  const missing = [];
  let inClass = null;
  lines.forEach((line, i) => {
    const top = TOP.exec(line);
    if (top) {
      if (!documented(lines, i)) missing.push(`${file}:${i + 1} ${top[1]}`);
      inClass = /^export (?:abstract )?class\b/.test(line) && !line.trimEnd().endsWith("}") ? top[1] : null;
      return;
    }
    if (line.startsWith("}")) {
      inClass = null;
      return;
    }
    const member = inClass !== null ? MEMBER.exec(line) : null;
    if (member && !documented(lines, i)) {
      missing.push(`${file}:${i + 1} ${inClass}.${member[1]}`);
    }
  });
  return missing;
}

const files = readdirSync(SRC).filter((f) => f.endsWith(".ts") && f !== "index.ts");
const missing = files.flatMap(missingIn);
if (missing.length > 0) {
  console.error(`docs-check: ${missing.length} public symbols lack a TSDoc comment:`);
  for (const m of missing) console.error(`  ${m}`);
  process.exit(1);
}
console.log(`docs-check: every public symbol in ${files.length} files has a TSDoc comment`);
