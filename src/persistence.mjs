import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export function atomicWrite(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  renameSync(temp, file);
}

export function readState(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return { completed: [], checkpoint: null }; throw error; }
}

export function saveCheckpoint(stateFile, checkpoint) {
  const state = readState(stateFile);
  atomicWrite(stateFile, { ...state, checkpoint });
}

export function completeCycle(stateFile, cycleId) {
  const state = readState(stateFile);
  if (state.completed.includes(cycleId)) return false;
  atomicWrite(stateFile, { ...state, completed: [...state.completed, cycleId], checkpoint: null });
  return true;
}

export function logEvent(file, event) {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify({ timestamp: new Date().toISOString(), ...event })}\n`, 'utf8');
}

export function checkpointFile(dir) { return join(dir, 'state.json'); }
