# Luminode

Luminode is a VS Code extension that animates how code runs, step by step.

This repository contains the shared contract (`@luminode/core`) and the JavaScript execution recorder (`@luminode/recorder`), which parses JavaScript, instruments statements, runs code safely in an isolated child process using `node:vm`, and outputs an ordered list of `Step` records.

## Repository Structure

```text
luminode/
  packages/
    core/       # Shared Step, Change, and StepKind TypeScript types (no runtime logic)
    recorder/   # AST instrumenter, sandboxed VM runner, CLI, and Vitest suite
  fixtures/
    loop.js     # Sample JavaScript input
    loop.json   # Expected Step[] output
```

## The `Step` Format

Defined in [`packages/core/src/index.ts`](packages/core/src/index.ts):

```ts
type StepKind = 'assign' | 'call' | 'return' | 'branch' | 'loop' | 'exception';

type Change = {
  name: string;
  value: string | number | boolean | null;
};

type Step = {
  seq: number;       // 1, 2, 3...
  line: number;      // source line that ran
  kind: StepKind;
  changes: Change[]; // variables whose value changed in this step
  explain: string;   // one-line plain-English text from a template
};
```

## Getting Started

```bash
pnpm install
pnpm build
```

## Running Tests & Checks

```bash
pnpm test       # Run Vitest test suite
pnpm typecheck  # Run strict TypeScript typechecking
pnpm lint       # Run ESLint
```

## Recording a File from the Command Line

Build the packages once (`pnpm build`), then run:

```bash
pnpm record fixtures/loop.js
```

This outputs the recorded `Step[]` JSON array to stdout.
