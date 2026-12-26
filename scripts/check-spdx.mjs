// SPDX-License-Identifier: AGPL-3.0-only
// Fails if any source file's first line lacks the AGPL SPDX identifier.
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, extname } from 'node:path';

const TAG = 'SPDX-License-Identifier: AGPL-3.0-only';
const DIRS = ['src', 'tests', 'scripts'];
const FILES = ['index.html', 'vite.config.ts', 'vitest.config.ts', 'playwright.config.ts', 'svelte.config.js'];
const EXTS = new Set(['.ts', '.svelte', '.js', '.mjs', '.css', '.html']);
const SKIP = new Set(['node_modules', 'out']);

/** @param {string} dir @returns {string[]} */
function walk(dir) {
  if (!existsSync(dir)) return [];
  /** @type {string[]} */
  const found = [];
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) found.push(...walk(path));
    else if (EXTS.has(extname(name))) found.push(path);
  }
  return found;
}

const files = [...DIRS.flatMap(walk), ...FILES.filter((f) => existsSync(f))];
const missing = files.filter((f) => {
  const firstLine = readFileSync(f, 'utf8').split('\n', 1)[0];
  return !firstLine.includes(TAG);
});

if (missing.length > 0) {
  console.error(`Missing "${TAG}" on the first line of:`);
  for (const f of missing) console.error(`  ${f}`);
  process.exit(1);
}
console.log(`SPDX check passed (${files.length} files).`);
