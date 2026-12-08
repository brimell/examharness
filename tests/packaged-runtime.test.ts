import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const requireCjs = createRequire(import.meta.url);

describe('Packaged dist/ layout & portable local installer verification', () => {
  it('installs dist/ into a disposable plugins directory, loads built bundles cleanly and preserves sibling data/ on update', async () => {
    // Ensure dist/ exists
    execFileSync(process.execPath, [path.join(root, 'scripts/build.mjs')], { cwd: root });

    const pluginsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-plugins-verify-'));
    try {
      // First installation via official portable installer
      execFileSync(process.execPath, [path.join(root, 'scripts/install-plugin-local.mjs'), pluginsRoot], { cwd: root });

      const installedRoot = path.join(pluginsRoot, 'examharness');
      const installedDist = path.join(installedRoot, 'dist');
      for (const expected of ['manifest.json', 'main.js', 'backend.cjs', 'styles.css', 'LICENSE']) {
        assert.equal(fs.existsSync(path.join(installedDist, expected)), true, `Missing ${expected} in installed dist/`);
      }

      // Load compiled CommonJS backend bundle and ES module frontend bundle
      const backendMod = requireCjs(path.join(installedDist, 'backend.cjs'));
      assert.equal(typeof backendMod.activate, 'function');

      const frontendMod = await import(pathToFileURL(path.join(installedDist, 'main.js')).href);
      assert.equal(typeof frontendMod.activate, 'function');

      // Activate packaged backend against sibling data/ directory
      const dataDir = path.join(installedRoot, 'data');
      const abort = new AbortController();
      const handlers = new Map<string, (input: unknown) => unknown>();
      const cleanup = backendMod.activate({
        manifest: JSON.parse(fs.readFileSync(path.join(installedDist, 'manifest.json'), 'utf8')),
        directory: installedDist,
        dataDirectory: dataDir,
        signal: abort.signal,
        cleanup() {},
        learning: { graph: () => ({ propositions: [], logicalEdges: [] }) },
        inference: { catalog: async () => ({ models: [], defaults: null, slots: {} }) },
        workers: {
          register: () => () => {},
          start: () => { throw new Error('unused'); },
          list: () => [],
          get: () => { throw new Error('unused'); },
          subscribe: () => () => {},
          wait: async () => ({}),
          cancel: () => {},
        },
        registerInstructions: () => () => {},
        registerTools: () => () => {},
        handle(name: string, fn: (input: unknown) => unknown) { handlers.set(name, fn); return () => {}; },
        events: { emit() {} },
      });

      await handlers.get('save-subject')!({ name: 'Persistent Subject' });
      assert.equal(fs.existsSync(path.join(dataDir, 'examharness.json')), true);
      cleanup();
      abort.abort();

      // Re-run local installer update and verify sibling data/examharness.json was preserved intact!
      execFileSync(process.execPath, [path.join(root, 'scripts/install-plugin-local.mjs'), pluginsRoot], { cwd: root });
      const persisted = JSON.parse(fs.readFileSync(path.join(dataDir, 'examharness.json'), 'utf8'));
      assert.equal(persisted.subjects[0].name, 'Persistent Subject');
    } finally {
      fs.rmSync(pluginsRoot, { recursive: true, force: true });
    }
  });
});
