import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const errors = [];

// 1. Validate manifest.json
const manifestPath = path.join(root, 'manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
if (manifest.apiVersion !== 1) errors.push('manifest.json: apiVersion must be 1.');
if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(manifest.id)) errors.push('manifest.json: id must be lowercase hyphenated ASCII.');
if (!/^\d+\.\d+\.\d+$/.test(manifest.version)) errors.push('manifest.json: version must be x.y.z.');
if (!/^\d+\.\d+\.\d+$/.test(manifest.minAppVersion)) errors.push('manifest.json: minAppVersion must be x.y.z.');
if (manifest.main !== 'main.js' || manifest.backend !== 'backend.cjs' || manifest.styles !== 'styles.css') {
  errors.push('manifest.json: entry points must address root dist files (main.js, backend.cjs, styles.css).');
}

// 2. Static security & safety checks over TypeScript source files
function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (/\.(ts|css)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const FORBIDDEN = [
  { pattern: /\beval\s*\(/, reason: 'Dynamic eval() is forbidden.' },
  { pattern: /\bnew\s+Function\s*\(/, reason: 'new Function() is forbidden.' },
  { pattern: /\.(innerHTML|outerHTML)\s*=/, reason: 'Unsanitised HTML assignment is forbidden; use DOM nodes or ctx.ui.mountMarkdown.' },
  { pattern: /\binsertAdjacentHTML\s*\(/, reason: 'insertAdjacentHTML is forbidden.' },
  { pattern: /node:child_process|require\(['"]child_process['"]\)/, reason: 'Executing subprocesses / student code is forbidden.' },
  { pattern: /\bdebugger\b/, reason: 'Remove debugger statements.' },
  { pattern: /sk-[A-Za-z0-9]{20,}/, reason: 'Potential hardcoded secret token detected.' },
];

for (const file of [...walk(path.join(root, 'src')), ...walk(path.join(root, 'tests'))]) {
  const rel = path.relative(root, file);
  const isSrc = rel.startsWith(`src${path.sep}`);
  const content = fs.readFileSync(file, 'utf8');
  for (const rule of FORBIDDEN) {
    if (!isSrc && rule.reason.includes('subprocesses')) continue;
    if (rule.pattern.test(content)) {
      errors.push(`${rel}: ${rule.reason}`);
    }
  }
}

if (errors.length) {
  console.error('Lint failed:\n' + errors.map(e => `  - ${e}`).join('\n'));
  process.exit(1);
}
console.log('Lint checks passed.');
