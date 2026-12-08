import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const manifest = JSON.parse(readFileSync('manifest.json', 'utf8'));
if (pkg.version !== manifest.version) throw new Error('Package and manifest versions must match.');
if (execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim()) throw new Error('Commit all changes before releasing.');
const run = (command, args) => execFileSync(command, args, { stdio: 'inherit' });
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
run('npm', ['run', 'check']);
run('npm', ['run', 'package']);
run('gh', ['release', 'create', `v${pkg.version}`, `releases/${manifest.id}-${pkg.version}.zip`, '--target', commit, '--title', `${manifest.name} ${pkg.version}`, '--generate-notes']);
