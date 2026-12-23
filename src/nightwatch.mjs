import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { collectGitHubEvidence } from './collector.mjs';
import { createRunner, extractReport } from './agents.mjs';
import { atomicWrite, completeCycle, logEvent, readState, saveCheckpoint } from './persistence.mjs';

export function cycleIdAt(date = new Date()) {
  const slot = Math.floor(date.getTime() / (30 * 60 * 1000));
  return `nightwatch-${slot}`;
}

export async function runCycle({ env = process.env, cwd = process.cwd(), now = env.NIGHTWATCH_TEST_NOW ? new Date(env.NIGHTWATCH_TEST_NOW) : new Date(), simulateCrash = false, collector = collectGitHubEvidence, sleep = delay, maxCollectionAttempts = 3 } = {}) {
  const dir = resolve(env.NIGHTWATCH_STATE_DIR || join(cwd, 'runs'));
  mkdirSync(dir, { recursive: true });
  const stateFile = join(dir, 'state.json');
  const logFile = join(dir, 'cycles.jsonl');
  const reportFile = join(cwd, 'morning-report.md');
  const currentCycleId = cycleIdAt(now);
  let cycleId = currentCycleId;
  try {
    const state = readState(stateFile);
    const saved = state.checkpoint;
    const checkpoint = saved?.checkpoint || null;
    if (checkpoint) cycleId = saved.cycleId;
    if (state.completed.includes(cycleId)) return { skipped: true, cycleId };

    const owner = env.GITHUB_OWNER || 'mock-owner';
    const repo = env.GITHUB_REPO || 'mock-repo';
    let evidence;
    if (checkpoint) {
      evidence = JSON.parse(checkpoint.state.input.evidence);
    } else {
      evidence = await collectWithRetries({ collector, owner, repo, token: env.GITHUB_TOKEN, mock: env.NIGHTWATCH_MOCK === 'true', cwd: env.MONITORED_REPO_PATH || cwd, attempts: maxCollectionAttempts, sleep, logFile, cycleId });
      logEvent(logFile, { cycleId, type: 'evidence-collected', evidence });
    }

    const modelId = env.NIGHTWATCH_MOCK === 'true' ? 'echo' : (env.OMEGA_MODEL || 'openai:gpt-4o-mini');
    const onEvent = event => {
      if (event.kind === 'workflow.checkpointed') {
        saveCheckpoint(stateFile, { cycleId, checkpoint: event.checkpoint });
        logEvent(logFile, { cycleId, type: 'checkpoint', phase: event.checkpoint.phase, superstep: event.checkpoint.superstep });
        if (simulateCrash) throw new Error('Simulated process interruption after durable checkpoint');
        if (env.NIGHTWATCH_CRASH_AFTER_CHECKPOINT === 'true') process.exit(86);
      }
    };
    const { runner, workflow } = createRunner({ modelId, onEvent });
    const run = checkpoint
      ? await runner.resume(workflow, { input: checkpoint.state.input }, { checkpoint })
      : await runner.run(workflow, { input: { cycleId, evidence: JSON.stringify(evidence) } });
    if (run?.status !== 'succeeded') throw new Error(`Omega workflow did not succeed (status: ${run?.status || 'unknown'}): ${run?.error?.message || 'no workflow error detail'}`);

    const body = env.NIGHTWATCH_MOCK === 'true' ? formatMockReport(evidence) : extractReport(run);
    const report = `# NightWatch maintenance report\n\n- Repository: ${owner}/${repo}\n- Cycle: ${cycleId}\n- Generated: ${now.toISOString()}\n\n${body}\n`;
    writeFileSync(reportFile, report, 'utf8');
    const completed = completeCycle(stateFile, cycleId);
    if (completed) logEvent(logFile, { cycleId, type: 'report-written', reportFile });
    return { cycleId, reportFile, report, resumed: Boolean(checkpoint), completed };
  } catch (error) {
    logEvent(logFile, { cycleId, type: 'cycle-error', error: error.message });
    throw error;
  }
}

async function collectWithRetries({ collector, owner, repo, token, mock, cwd, attempts, sleep, logFile, cycleId }) {
  const limit = Math.min(3, Math.max(1, Number.isInteger(attempts) ? attempts : 3));
  for (let attempt = 1; attempt <= limit; attempt += 1) {
    try { return await collector({ owner, repo, token, mock, cwd }); }
    catch (error) {
      const retryable = isTransientCollectionError(error);
      if (!retryable || attempt === limit) throw error;
      const delayMs = 250 * attempt;
      logEvent(logFile, { cycleId, type: 'collection-retry', attempt, nextAttempt: attempt + 1, delayMs, error: error.message });
      await sleep(delayMs);
    }
  }
  throw new Error('Collection retry loop ended unexpectedly');
}

export function isTransientCollectionError(error) {
  const status = Number(error?.status || error?.response?.status);
  if (status === 408 || status === 429 || status >= 500) return true;
  if (['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'ENETUNREACH', 'ECONNREFUSED'].includes(error?.code)) return true;
  return /timeout|temporar|rate limit|network|socket hang up|fetch failed/i.test(error?.message || '');
}

function delay(ms) { return new Promise(resolveDelay => setTimeout(resolveDelay, ms)); }

export async function runLoop({ env = process.env, signal, cycle = runCycle } = {}) {
  const intervalMs = Number(env.NIGHTWATCH_INTERVAL_MS || 30 * 60 * 1000);
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) throw new Error('NIGHTWATCH_INTERVAL_MS must be a positive number');
  while (!signal?.aborted) {
    try { await cycle({ env }); }
    catch { /* runCycle already logged the timestamped final failure */ }
    if (signal?.aborted) break;
    await waitForNextCycle(intervalMs, signal);
  }
}

function waitForNextCycle(intervalMs, signal) {
  return new Promise(resolveWait => {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolveWait();
    };
    const timer = setTimeout(finish, intervalMs);
    if (signal?.aborted) finish();
    else signal?.addEventListener('abort', finish, { once: true });
  });
}

function formatMockReport(evidence) {
  const sections = ['## Prioritized findings'];
  if (evidence.failedActions.length) sections.push(`### High — Failed GitHub Actions\n${evidence.failedActions.map(run => `- ${run.name} run #${run.runNumber}: ${run.url}`).join('\n')}`);
  if (evidence.openIssues.length) sections.push(`### Medium — Open issues\n${evidence.openIssues.map(issue => `- #${issue.number} ${issue.title}: ${issue.url}`).join('\n')}`);
  if (evidence.outdatedDependencies.length) sections.push(`### Normal — Outdated npm dependencies\n${evidence.outdatedDependencies.map(dep => `- ${dep.name}: ${dep.current} → ${dep.wanted} (latest ${dep.latest})`).join('\n')}`);
  if (sections.length === 1) sections.push('No maintenance findings.');
  return sections.join('\n\n');
}

export function readReport(file) { return readFileSync(file, 'utf8'); }
export { atomicWrite };
