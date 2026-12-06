import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Step } from '@luminode/core';
import { record } from '../src/index.js';

const testDir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(testDir, '../../..');

describe('record', () => {
  it('records fixtures/loop.js matching fixtures/loop.json', () => {
    const code = readFileSync(resolve(rootDir, 'fixtures/loop.js'), 'utf8');
    const expected = JSON.parse(
      readFileSync(resolve(rootDir, 'fixtures/loop.json'), 'utf8')
    ) as Step[];

    const actual = record(code);
    expect(actual).toEqual(expected);
  });

  it('stops an infinite while(true){} loop at the step cap', () => {
    const steps = record('while (true) {}', { maxSteps: 100 });
    expect(steps).toHaveLength(101);
    const last = steps[steps.length - 1];
    expect(last?.kind).toBe('exception');
    expect(last?.seq).toBe(101);
    expect(last?.explain).toContain('100');
  });

  it('stops an infinite loop at the default step cap or timeout', () => {
    const steps = record('while (true) {}');
    const last = steps[steps.length - 1];
    expect(last?.kind).toBe('exception');
    expect(steps.length).toBeLessThanOrEqual(10001);
  });

  it('stops at timeout when execution exceeds timeoutMs', () => {
    const steps = record('while (true) {}', {
      maxSteps: 10_000_000,
      timeoutMs: 50
    });
    const last = steps[steps.length - 1];
    expect(last?.kind).toBe('exception');
    expect(last?.explain).toMatch(/timed out/i);
  });

  it('returns a single exception step for a syntax error with line number', () => {
    const code = ['let a = 1', 'let b = '].join('\n');
    const steps = record(code);
    expect(steps).toHaveLength(1);
    expect(steps[0]?.seq).toBe(1);
    expect(steps[0]?.kind).toBe('exception');
    expect(steps[0]?.line).toBe(2);
    expect(steps[0]?.changes).toEqual([]);
    expect(steps[0]?.explain).toContain('2');
  });

  it('records branch steps for if/else statements', () => {
    const code = [
      'let x = 10',
      'let label = ""',
      'if (x > 20) {',
      '  label = "big"',
      '} else {',
      '  label = "small"',
      '}'
    ].join('\n');

    const steps = record(code);
    const branchSteps = steps.filter((s) => s.kind === 'branch');
    expect(branchSteps).toHaveLength(1);
    expect(branchSteps[0]?.line).toBe(3);
    expect(branchSteps[0]?.changes).toEqual([]);
    expect(branchSteps[0]?.explain).toContain('false');

    const last = steps[steps.length - 1];
    expect(last?.kind).toBe('assign');
    expect(last?.line).toBe(6);
    expect(last?.changes).toEqual([{ name: 'label', value: 'small' }]);
  });

  it('records else-if branches accurately without evaluating skipped conditions', () => {
    const code = [
      'let score = 85',
      'let grade = "F"',
      'if (score >= 90) {',
      '  grade = "A"',
      '} else if (score >= 80) {',
      '  grade = "B"',
      '} else {',
      '  grade = "C"',
      '}'
    ].join('\n');

    const steps = record(code);
    const branchSteps = steps.filter((s) => s.kind === 'branch');
    expect(branchSteps).toHaveLength(2);
    expect(branchSteps[0]?.line).toBe(3);
    expect(branchSteps[0]?.explain).toContain('false');
    expect(branchSteps[1]?.line).toBe(5);
    expect(branchSteps[1]?.explain).toContain('true');

    const finalAssign = steps[steps.length - 1];
    expect(finalAssign?.changes).toEqual([{ name: 'grade', value: 'B' }]);
  });

  it('only reports variables that changed since the previous step', () => {
    const code = ['let a = 1', 'let b = 2', 'a = 10'].join('\n');
    const steps = record(code);
    expect(steps).toHaveLength(3);
    expect(steps[0]?.changes).toEqual([{ name: 'a', value: 1 }]);
    expect(steps[1]?.changes).toEqual([{ name: 'b', value: 2 }]);
    expect(steps[2]?.changes).toEqual([{ name: 'a', value: 10 }]);
  });
});
