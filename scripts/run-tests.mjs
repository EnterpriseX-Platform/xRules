// Runs every *.test.ts and *.test.tsx under src of the package it is started in, each file in its own process, three at a
// time (TEST_JOBS changes that). A name on the command line picks files: npm test -- approvals
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const pick = process.argv.slice(2);
const files = readdirSync('src', { recursive: true }).map(String).filter(f => /\.test\.tsx?$/.test(f) && (!pick.length || pick.some(p => f.includes(p)))).sort().map(f => join('src', f));
if (!files.length) { console.error('No test files found'); process.exit(1); }
const tsx = join(dirname(fileURLToPath(import.meta.url)), '..', 'node_modules', 'tsx', 'dist', 'cli.mjs');
const failed = []; let next = 0;
const one = file => new Promise(done => {
  // started as a program, not with --test: the test runner reads [name] in a path as a pattern
  const p = spawn(process.execPath, [tsx, file], { stdio: ['ignore', 'pipe', 'pipe'] }); let out = '';
  p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { out += d; });
  p.on('close', code => { if (code) failed.push(file); console.log(`${code ? 'FAIL' : 'ok  '} ${file}`); if (code) console.log(out); done(); });
});
const worker = async () => { while (next < files.length) await one(files[next++]); };
await Promise.all(Array.from({ length: Math.max(1, Number(process.env.TEST_JOBS) || 3) }, worker));
console.log(`${files.length - failed.length} of ${files.length} test files pass`);
process.exit(failed.length ? 1 : 0);
