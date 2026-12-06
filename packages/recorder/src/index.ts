import type { Step } from '@luminode/core';
import { instrument } from './instrument.js';
import { runInstrumented, type RunOptions } from './run.js';

export type RecordOptions = RunOptions;

export function record(code: string, opts?: RecordOptions): Step[] {
  const instrumented = instrument(code);
  if (!instrumented.ok) {
    return [instrumented.errorStep];
  }
  return runInstrumented(instrumented.code, instrumented.sites, opts);
}

export type { Step, Change, StepKind } from '@luminode/core';
export { instrument } from './instrument.js';
