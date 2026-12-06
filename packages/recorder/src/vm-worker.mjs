import { Buffer } from 'node:buffer';
import vm from 'node:vm';

class StepLimitError extends Error {
  constructor(line) {
    super('Step limit exceeded');
    this.name = 'StepLimitError';
    this.line = line;
  }
}

function serializeValue(val) {
  if (val === null) return null;
  if (typeof val === 'boolean' || typeof val === 'string') return val;
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : String(val);
  }
  if (typeof val === 'undefined') return 'undefined';
  if (typeof val === 'bigint') return `${val}n`;
  if (typeof val === 'function') {
    return val.name ? `[Function: ${val.name}]` : '[Function]';
  }
  try {
    const json = JSON.stringify(val);
    return json === undefined ? String(val) : json;
  } catch {
    return String(val);
  }
}

function formatDisplayValue(val) {
  if (val === null) return 'null';
  if (typeof val === 'string') {
    return val === 'undefined' ? 'undefined' : JSON.stringify(val);
  }
  return String(val);
}

function resolveOperand(operand, prev, curr) {
  if (operand.kind === 'literal') {
    return formatDisplayValue(operand.value);
  }
  if (operand.kind === 'ident') {
    const val = operand.name in prev ? prev[operand.name] : curr[operand.name];
    return val !== undefined ? formatDisplayValue(val) : operand.name;
  }
  return operand.text;
}

function computeChanges(prev, curr, site) {
  const forcedTargets = new Set();
  if (site) {
    if (site.type === 'decl') {
      for (const t of site.targets) forcedTargets.add(t);
    } else if (site.type === 'assign' || site.type === 'update') {
      forcedTargets.add(site.target);
    }
  }

  const changes = [];
  for (const [name, value] of Object.entries(curr)) {
    const changed = !(name in prev) || prev[name] !== value;
    if (changed || forcedTargets.has(name)) {
      changes.push({ name, value });
    }
  }
  return changes;
}

function formatExplain(site, prev, curr, branchTaken) {
  if (!site) return 'step executed';

  switch (site.type) {
    case 'decl': {
      const parts = site.targets.map((name) =>
        name in curr
          ? `${name} is set to ${formatDisplayValue(curr[name])}`
          : `${name} is declared`
      );
      return parts.join(', ');
    }

    case 'assign': {
      if (site.binary) {
        const leftStr = resolveOperand(site.binary.left, prev, curr);
        const rightStr = resolveOperand(site.binary.right, prev, curr);
        return `${site.target} = ${leftStr} ${site.binary.operator} ${rightStr}`;
      }
      const valStr =
        site.target in curr ? formatDisplayValue(curr[site.target]) : 'unknown';
      if (site.operator === '=') {
        return `${site.target} is set to ${valStr}`;
      }
      return `${site.target} becomes ${valStr}`;
    }

    case 'update': {
      const valStr =
        site.target in curr ? formatDisplayValue(curr[site.target]) : 'unknown';
      return `${site.target} becomes ${valStr}`;
    }

    case 'loop': {
      if (site.loopKind === 'for' && site.initVar) {
        const v = site.initVar;
        const valStr = v in curr ? formatDisplayValue(curr[v]) : 'unknown';
        if (!(v in prev)) {
          return `loop starts, ${v} is ${valStr}`;
        }
        if (prev[v] !== curr[v]) {
          return `${v} becomes ${valStr}`;
        }
        return `loop continues, ${v} is ${valStr}`;
      }
      return site.testText
        ? `loop continues (${site.testText} is true)`
        : 'loop continues';
    }

    case 'branch': {
      return `condition ${site.testText} is ${branchTaken ? 'true' : 'false'}`;
    }

    default:
      return 'step executed';
  }
}

function extractLineFromStack(err, fallbackLine) {
  if (err && typeof err.stack === 'string') {
    const match = /user-code\.js:(\d+)/.exec(err.stack);
    if (match && match[1]) {
      return Number.parseInt(match[1], 10);
    }
  }
  return fallbackLine;
}

async function main() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const { code, sites, timeoutMs, maxSteps } = input;

  const steps = [];
  let prevSnapshot = {};
  let lastLine = 1;

  const noopConsole = {
    log() {},
    info() {},
    warn() {},
    error() {},
    debug() {}
  };

  const sandbox = {
    console: noopConsole,
    __step(line, kind, rawSnapshot, siteId, branchTaken) {
      if (steps.length >= maxSteps) {
        throw new StepLimitError(line);
      }

      lastLine = line;
      const currSnapshot = {};
      if (rawSnapshot && typeof rawSnapshot === 'object') {
        for (const [k, v] of Object.entries(rawSnapshot)) {
          currSnapshot[k] = serializeValue(v);
        }
      }

      const site = sites[siteId];
      const changes = computeChanges(prevSnapshot, currSnapshot, site);
      const explain = formatExplain(site, prevSnapshot, currSnapshot, branchTaken);

      steps.push({
        seq: steps.length + 1,
        line,
        kind,
        changes,
        explain
      });

      prevSnapshot = currSnapshot;
    }
  };

  const context = vm.createContext(sandbox);

  try {
    vm.runInContext(code, context, {
      timeout: timeoutMs,
      filename: 'user-code.js'
    });
  } catch (err) {
    if (err instanceof StepLimitError) {
      steps.push({
        seq: steps.length + 1,
        line: err.line,
        kind: 'exception',
        changes: [],
        explain: `Execution stopped: reached step limit of ${maxSteps}`
      });
    } else if (
      err &&
      typeof err === 'object' &&
      (err.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT' ||
        (typeof err.message === 'string' && /timed out/i.test(err.message)))
    ) {
      steps.push({
        seq: steps.length + 1,
        line: lastLine,
        kind: 'exception',
        changes: [],
        explain: `Execution timed out after ${timeoutMs} ms`
      });
    } else {
      const errLine = extractLineFromStack(err, lastLine);
      const message = err instanceof Error ? err.message : String(err);
      steps.push({
        seq: steps.length + 1,
        line: errLine,
        kind: 'exception',
        changes: [],
        explain: message
      });
    }
  }

  process.stdout.write(JSON.stringify({ steps }));
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  process.stdout.write(
    JSON.stringify({
      steps: [
        {
          seq: 1,
          line: 1,
          kind: 'exception',
          changes: [],
          explain: `Worker error: ${message}`
        }
      ]
    })
  );
});
