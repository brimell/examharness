import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createExampleFixtures } from '../src/core/fixtures.ts';
import { buildExport, emptyState } from '../src/core/state.ts';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const state = emptyState();
const fixtures = createExampleFixtures(1_765_000_000_000);
state.subjects.push(fixtures.subject);
state.exams.push(...fixtures.exams);

const bundle = buildExport(state, '0.1.0', () => null);
bundle.exportedAt = '2026-12-08T00:00:00.000Z';

const target = path.join(root, 'examples', 'computer-systems-examples.json');
fs.writeFileSync(target, JSON.stringify(bundle, null, 2) + '\n', 'utf8');
console.log(`Wrote ${target}`);
