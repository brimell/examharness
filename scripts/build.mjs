import { build } from 'esbuild';
import { copyFile, lstat, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const out = path.join(root, 'dist');

try {
  const stat = await lstat(out);
  if (stat.isSymbolicLink()) {
    throw new Error('Refusing to build into a symlinked dist/ directory.');
  }
  try {
    await lstat(path.join(out, 'data'));
    throw new Error('Refusing to build over misplaced dist/data/. Move plugin data to sibling data/ first.');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
} catch (err) {
  if (err.code !== 'ENOENT') throw err;
}

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

await Promise.all([
  build({
    entryPoints: [path.join(root, 'src/frontend/index.ts')],
    outfile: path.join(out, 'main.js'),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    logLevel: 'warning',
  }),
  build({
    entryPoints: [path.join(root, 'src/backend/index.ts')],
    outfile: path.join(out, 'backend.cjs'),
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'node22',
    logLevel: 'warning',
  }),
  copyFile(path.join(root, 'manifest.json'), path.join(out, 'manifest.json')),
  copyFile(path.join(root, 'LICENSE'), path.join(out, 'LICENSE')),
  copyFile(path.join(root, 'src/frontend/styles.css'), path.join(out, 'styles.css')),
]);

try {
  await copyFile(path.join(root, 'README.md'), path.join(out, 'README.md'));
} catch (err) {
  if (err.code !== 'ENOENT') throw err;
}

console.log(`Built ExamHarness package into ${out}`);
