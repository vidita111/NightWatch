import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getOutdatedDependencies } from '../src/collector.mjs';

test('Windows dependency check invokes npm.cmd through cmd.exe in monitored repository directory', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'nightwatch-npm-check-'));
  writeFileSync(join(cwd, 'package.json'), '{"dependencies":{"sample":"^1.0.0"}}\n');
  const calls = [];
  try {
    const deps = await getOutdatedDependencies({
      cwd,
      platform: 'win32',
      execFileImpl: async (command, args, options) => {
        calls.push({ command, args, options });
        return { stdout: '{"sample":{"current":"1.0.0","wanted":"1.2.0","latest":"2.0.0"}}' };
      }
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].command, process.env.ComSpec || 'cmd.exe');
    assert.deepEqual(calls[0].args, ['/d', '/s', '/c', 'npm.cmd outdated --json']);
    assert.equal(calls[0].options.cwd, cwd);
    assert.deepEqual(deps, [{ name: 'sample', current: '1.0.0', wanted: '1.2.0', latest: '2.0.0' }]);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});
