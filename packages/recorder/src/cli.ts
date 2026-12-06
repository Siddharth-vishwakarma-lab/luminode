import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { record } from './index.js';

function main(): void {
  const fileArg = process.argv[2];
  if (!fileArg) {
    console.error('Usage: luminode-record <file.js>');
    process.exitCode = 1;
    return;
  }

  const fullPath = resolve(process.cwd(), fileArg);
  const source = readFileSync(fullPath, 'utf8');
  const steps = record(source);
  process.stdout.write(`${JSON.stringify(steps, null, 2)}\n`);
}

main();
