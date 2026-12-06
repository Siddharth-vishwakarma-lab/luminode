import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { Step } from '@luminode/core';
import type { StepSite } from './instrument.js';

export type RunOptions = {
  timeoutMs?: number;
  maxSteps?: number;
};

const DEFAULT_TIMEOUT_MS = 2000;
const DEFAULT_MAX_STEPS = 10000;
const WORKER_PATH = fileURLToPath(new URL('./vm-worker.mjs', import.meta.url));

export function runInstrumented(
  code: string,
  sites: StepSite[],
  opts?: RunOptions
): Step[] {
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxSteps = opts?.maxSteps ?? DEFAULT_MAX_STEPS;

  const payload = JSON.stringify({
    code,
    sites,
    timeoutMs,
    maxSteps
  });

  const result = spawnSync(process.execPath, [WORKER_PATH], {
    input: payload,
    encoding: 'utf8',
    timeout: timeoutMs + 1000,
    maxBuffer: 64 * 1024 * 1024
  });

  if (result.stdout) {
    try {
      const parsed = JSON.parse(result.stdout) as { steps?: Step[] };
      if (Array.isArray(parsed.steps)) {
        return parsed.steps;
      }
    } catch {
      // Fall through to error handling below
    }
  }

  const errCode = (result.error as NodeJS.ErrnoException | undefined)?.code;
  if (errCode === 'ETIMEDOUT') {
    return [
      {
        seq: 1,
        line: 1,
        kind: 'exception',
        changes: [],
        explain: `Execution timed out after ${timeoutMs} ms`
      }
    ];
  }

  const errMessage =
    result.error?.message ??
    (result.stderr ? result.stderr.trim() : '') ??
    'Unknown worker failure';

  return [
    {
      seq: 1,
      line: 1,
      kind: 'exception',
      changes: [],
      explain: `Worker error: ${errMessage || 'Unknown failure'}`
    }
  ];
}
