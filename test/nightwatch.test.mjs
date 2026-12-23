import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cycleIdAt, runCycle, runLoop } from '../src/nightwatch.mjs';
import { readState } from '../src/persistence.mjs';

function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), 'nightwatch-test-'));
  const env = { NIGHTWATCH_MOCK: 'true', NIGHTWATCH_STATE_DIR: join(cwd, 'runs'), GITHUB_OWNER: 'acme', GITHUB_REPO: 'app' };
  return { cwd, env, close: () => rmSync(cwd, { recursive: true, force: true }) };
}

test('mock cycle creates a report and duplicate cycle is skipped', async () => {
  const f = fixture();
  try {
    const first = await runCycle({ env: f.env, cwd: f.cwd, now: new Date('2026-10-05T02:00:00Z') });
    assert.equal(first.completed, true);
    const report = readFileSync(join(f.cwd, 'morning-report.md'), 'utf8');
    assert.match(report, /NightWatch maintenance report/);
    assert.match(report, /High — Failed GitHub Actions/);
    assert.match(report, /Medium — Open issues/);
    assert.equal((await runCycle({ env: f.env, cwd: f.cwd, now: new Date('2026-10-05T02:00:00Z') })).skipped, true);
    assert.equal(readState(join(f.cwd, 'runs', 'state.json')).completed.length, 1);
  } finally { f.close(); }
});

test('an abruptly terminated process resumes from its atomically saved workflow checkpoint', async () => {
  const f = fixture();
  const now = '2026-10-05T02:30:00Z';
  const later = '2026-10-05T03:00:00Z';
  const env = { ...process.env, ...f.env, NIGHTWATCH_TEST_NOW: now, NIGHTWATCH_CRASH_AFTER_CHECKPOINT: 'true' };
  try {
    const child = spawn(process.execPath, ['src/index.mjs', '--once'], { cwd: new URL('..', import.meta.url), env, stdio: ['ignore', 'pipe', 'pipe'] });
    let childOutput = '';
    child.stdout.on('data', chunk => { childOutput += chunk; });
    child.stderr.on('data', chunk => { childOutput += chunk; });
    const exit = await new Promise(resolveExit => child.once('exit', (code, signal) => resolveExit({ code, signal })));
    assert.equal(exit.code, 86, `child exited by signal ${exit.signal}: ${childOutput}`);
    assert.ok(readState(join(f.cwd, 'runs', 'state.json')).checkpoint);
    const recovered = await runCycle({ env: { ...f.env, NIGHTWATCH_TEST_NOW: later }, cwd: f.cwd });
    assert.equal(recovered.resumed, true);
    assert.equal(recovered.cycleId, cycleIdAt(new Date(now)));
    const state = readState(join(f.cwd, 'runs', 'state.json'));
    assert.ok(state.completed.includes(cycleIdAt(new Date(now))));
    assert.equal(state.completed.includes(cycleIdAt(new Date(later))), false);
    const evidenceEvents = readFileSync(join(f.cwd, 'runs', 'cycles.jsonl'), 'utf8').split('\n').filter(line => line.includes('"type":"evidence-collected"'));
    assert.equal(evidenceEvents.length, 1, 'recovery must not collect fresh evidence');
  } finally { f.close(); }
});

test('transient collection errors retry at most three times and log retries plus final failure', async () => {
  const f = fixture();
  let attempts = 0;
  try {
    await assert.rejects(runCycle({
      env: f.env,
      cwd: f.cwd,
      now: new Date('2026-10-05T04:00:00Z'),
      collector: async () => { attempts += 1; const error = new Error('temporary connection reset'); error.code = 'ECONNRESET'; throw error; },
      sleep: async () => {}
    }), /temporary connection reset/);
    assert.equal(attempts, 3);
    const entries = readFileSync(join(f.cwd, 'runs', 'cycles.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(entries.filter(entry => entry.type === 'collection-retry').length, 2);
    assert.equal(entries.at(-1).type, 'cycle-error');
    assert.equal(typeof entries.at(-1).timestamp, 'string');
  } finally { f.close(); }
});

test('runLoop starts multiple cycles and stops after shutdown is requested', async () => {
  const controller = new AbortController();
  let cycles = 0;
  await runLoop({
    env: { NIGHTWATCH_INTERVAL_MS: '1' },
    signal: controller.signal,
    cycle: async () => {
      cycles += 1;
      if (cycles === 3) controller.abort();
    }
  });
  assert.equal(cycles, 3);
});

test('runLoop finishes an active cycle and starts no cycle after shutdown', async () => {
  const controller = new AbortController();
  let cycles = 0;
  let finishActiveCycle;
  const loop = runLoop({
    env: { NIGHTWATCH_INTERVAL_MS: '60000' },
    signal: controller.signal,
    cycle: async () => {
      cycles += 1;
      await new Promise(resolveCycle => { finishActiveCycle = resolveCycle; });
    }
  });
  await new Promise(resolveReady => setImmediate(resolveReady));
  controller.abort();
  finishActiveCycle();
  await loop;
  assert.equal(cycles, 1);
});

test('cycle IDs divide time into half-hour slots', () => {
  assert.equal(cycleIdAt(new Date('2026-10-05T02:00:00Z')), cycleIdAt(new Date('2026-10-05T02:29:59Z')));
  assert.notEqual(cycleIdAt(new Date('2026-10-05T02:00:00Z')), cycleIdAt(new Date('2026-10-05T02:30:00Z')));
});
