import * as acorn from 'acorn';
import { generate } from 'astring';
import type { Step, StepKind } from '@luminode/core';

export type OperandMeta =
  | { kind: 'ident'; name: string }
  | { kind: 'literal'; value: string | number | boolean | null }
  | { kind: 'expr'; text: string };

export type BinaryMeta = {
  operator: string;
  left: OperandMeta;
  right: OperandMeta;
};

export type StepSite =
  | {
      type: 'decl';
      line: number;
      targets: string[];
    }
  | {
      type: 'assign';
      line: number;
      target: string;
      operator: string;
      binary?: BinaryMeta;
    }
  | {
      type: 'update';
      line: number;
      target: string;
    }
  | {
      type: 'loop';
      line: number;
      loopKind: 'for' | 'while' | 'do-while';
      initVar?: string;
      testText?: string;
    }
  | {
      type: 'branch';
      line: number;
      testText: string;
    };

export type InstrumentResult =
  | {
      ok: true;
      code: string;
      sites: StepSite[];
    }
  | {
      ok: false;
      errorStep: Step;
    };

type AnyNode = acorn.AnyNode;

function getLine(node: { loc?: acorn.SourceLocation | null | undefined }): number {
  return node.loc?.start.line ?? 1;
}

function makeIdent(name: string): acorn.Identifier {
  return { type: 'Identifier', name, start: 0, end: 0 };
}

function makeLiteral(value: string | number | boolean | null): acorn.Literal {
  return {
    type: 'Literal',
    value,
    raw: JSON.stringify(value),
    start: 0,
    end: 0
  };
}

function makeSnapshotObject(vars: string[]): acorn.ObjectExpression {
  const properties: acorn.Property[] = vars.map((name) => ({
    type: 'Property',
    key: makeIdent(name),
    value: makeIdent(name),
    kind: 'init',
    method: false,
    shorthand: true,
    computed: false,
    start: 0,
    end: 0
  }));

  return {
    type: 'ObjectExpression',
    properties,
    start: 0,
    end: 0
  };
}

function makeStepExpression(
  line: number,
  kind: StepKind,
  vars: string[],
  siteId: number,
  extraArgs: acorn.Expression[] = []
): acorn.CallExpression {
  return {
    type: 'CallExpression',
    callee: makeIdent('__step'),
    arguments: [
      makeLiteral(line),
      makeLiteral(kind),
      makeSnapshotObject(vars),
      makeLiteral(siteId),
      ...extraArgs
    ],
    optional: false,
    start: 0,
    end: 0
  };
}

function makeStepStatement(
  line: number,
  kind: StepKind,
  vars: string[],
  siteId: number
): acorn.ExpressionStatement {
  return {
    type: 'ExpressionStatement',
    expression: makeStepExpression(line, kind, vars, siteId),
    start: 0,
    end: 0
  };
}

function extractPatternNames(pattern: acorn.Pattern | null | undefined): string[] {
  if (!pattern) return [];
  switch (pattern.type) {
    case 'Identifier':
      return [pattern.name];
    case 'ObjectPattern':
      return pattern.properties.flatMap((prop) =>
        prop.type === 'RestElement'
          ? extractPatternNames(prop.argument)
          : extractPatternNames(prop.value)
      );
    case 'ArrayPattern':
      return pattern.elements.flatMap((el) => extractPatternNames(el));
    case 'RestElement':
      return extractPatternNames(pattern.argument);
    case 'AssignmentPattern':
      return extractPatternNames(pattern.left);
    default:
      return [];
  }
}

function extractOperandMeta(expr: acorn.Expression | acorn.PrivateIdentifier): OperandMeta {
  if (expr.type === 'Identifier') {
    return { kind: 'ident', name: expr.name };
  }
  if (expr.type === 'Literal') {
    const val = expr.value;
    if (
      typeof val === 'string' ||
      typeof val === 'number' ||
      typeof val === 'boolean' ||
      val === null
    ) {
      return { kind: 'literal', value: val };
    }
  }
  return { kind: 'expr', text: generate(expr as AnyNode) };
}

function formatTarget(node: acorn.Pattern | acorn.Expression): string {
  if (node.type === 'Identifier') {
    return node.name;
  }
  return generate(node as AnyNode);
}

class Instrumenter {
  private readonly sites: StepSite[] = [];
  private readonly scopes: Set<string>[] = [new Set()];

  private addSite(site: StepSite): number {
    const id = this.sites.length;
    this.sites.push(site);
    return id;
  }

  private pushScope(): void {
    this.scopes.push(new Set());
  }

  private popScope(): void {
    if (this.scopes.length > 1) {
      this.scopes.pop();
    }
  }

  private declareVar(name: string): void {
    const current = this.scopes[this.scopes.length - 1];
    current?.add(name);
  }

  private getVisibleVars(): string[] {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const scope of this.scopes) {
      for (const name of scope) {
        if (!seen.has(name)) {
          seen.add(name);
          result.push(name);
        }
      }
    }
    return result;
  }

  public instrumentProgram(program: acorn.Program): { code: string; sites: StepSite[] } {
    program.body = this.transformStatementList(program.body as acorn.Statement[]);
    return {
      code: generate(program),
      sites: this.sites
    };
  }

  private transformStatementList(stmts: acorn.Statement[]): acorn.Statement[] {
    const out: acorn.Statement[] = [];
    for (const stmt of stmts) {
      out.push(...this.transformStatement(stmt));
    }
    return out;
  }

  private ensureBlock(stmt: acorn.Statement): acorn.BlockStatement {
    if (stmt.type === 'BlockStatement') {
      return stmt;
    }
    return {
      type: 'BlockStatement',
      body: [stmt],
      start: stmt.start,
      end: stmt.end
    };
  }

  private transformBlock(block: acorn.BlockStatement, extraVars: string[] = []): acorn.BlockStatement {
    this.pushScope();
    for (const name of extraVars) {
      this.declareVar(name);
    }
    block.body = this.transformStatementList(block.body);
    this.popScope();
    return block;
  }

  private transformStatement(stmt: acorn.Statement): acorn.Statement[] {
    const line = getLine(stmt);

    switch (stmt.type) {
      case 'VariableDeclaration': {
        const targets: string[] = [];
        for (const decl of stmt.declarations) {
          const names = extractPatternNames(decl.id);
          for (const name of names) {
            this.declareVar(name);
            targets.push(name);
          }
        }
        const siteId = this.addSite({ type: 'decl', line, targets });
        return [
          stmt,
          makeStepStatement(line, 'assign', this.getVisibleVars(), siteId)
        ];
      }

      case 'ExpressionStatement': {
        const expr = stmt.expression;
        if (expr.type === 'AssignmentExpression') {
          const target = formatTarget(expr.left);
          const binary: BinaryMeta | undefined =
            expr.operator === '=' && expr.right.type === 'BinaryExpression'
              ? {
                  operator: expr.right.operator,
                  left: extractOperandMeta(expr.right.left),
                  right: extractOperandMeta(expr.right.right)
                }
              : undefined;

          const siteId = this.addSite({
            type: 'assign',
            line,
            target,
            operator: expr.operator,
            ...(binary ? { binary } : {})
          });
          return [
            stmt,
            makeStepStatement(line, 'assign', this.getVisibleVars(), siteId)
          ];
        }

        if (expr.type === 'UpdateExpression') {
          const target = formatTarget(expr.argument);
          const siteId = this.addSite({ type: 'update', line, target });
          return [
            stmt,
            makeStepStatement(line, 'assign', this.getVisibleVars(), siteId)
          ];
        }

        // TODO(v1): instrument CallExpression ('call') and ReturnStatement ('return')
        return [stmt];
      }

      case 'ForStatement': {
        this.pushScope();
        let initVar: string | undefined;

        if (stmt.init) {
          if (stmt.init.type === 'VariableDeclaration') {
            const names = stmt.init.declarations.flatMap((d) => extractPatternNames(d.id));
            for (const name of names) {
              this.declareVar(name);
            }
            if (names.length === 1) {
              initVar = names[0];
            }
          } else if (
            stmt.init.type === 'AssignmentExpression' &&
            stmt.init.left.type === 'Identifier'
          ) {
            initVar = stmt.init.left.name;
          }
        }

        const testText = stmt.test ? generate(stmt.test) : undefined;
        const siteId = this.addSite({
          type: 'loop',
          line,
          loopKind: 'for',
          ...(initVar !== undefined ? { initVar } : {}),
          ...(testText !== undefined ? { testText } : {})
        });

        const loopStep = makeStepStatement(line, 'loop', this.getVisibleVars(), siteId);
        const bodyBlock = this.ensureBlock(stmt.body);
        bodyBlock.body = [loopStep, ...this.transformStatementList(bodyBlock.body)];
        stmt.body = bodyBlock;
        this.popScope();
        return [stmt];
      }

      case 'WhileStatement': {
        const testText = generate(stmt.test);
        const siteId = this.addSite({
          type: 'loop',
          line,
          loopKind: 'while',
          testText
        });
        this.pushScope();
        const loopStep = makeStepStatement(line, 'loop', this.getVisibleVars(), siteId);
        const bodyBlock = this.ensureBlock(stmt.body);
        bodyBlock.body = [loopStep, ...this.transformStatementList(bodyBlock.body)];
        stmt.body = bodyBlock;
        this.popScope();
        return [stmt];
      }

      case 'DoWhileStatement': {
        const testText = generate(stmt.test);
        const siteId = this.addSite({
          type: 'loop',
          line,
          loopKind: 'do-while',
          testText
        });
        this.pushScope();
        const loopStep = makeStepStatement(line, 'loop', this.getVisibleVars(), siteId);
        const bodyBlock = this.ensureBlock(stmt.body);
        bodyBlock.body = [loopStep, ...this.transformStatementList(bodyBlock.body)];
        stmt.body = bodyBlock;
        this.popScope();
        return [stmt];
      }

      case 'IfStatement': {
        const testText = generate(stmt.test);
        const siteId = this.addSite({
          type: 'branch',
          line,
          testText
        });
        const vars = this.getVisibleVars();
        const condIdent = makeIdent('__luminode_cond');
        const boolCall: acorn.CallExpression = {
          type: 'CallExpression',
          callee: makeIdent('Boolean'),
          arguments: [condIdent],
          optional: false,
          start: 0,
          end: 0
        };
        const wrappedTest: acorn.CallExpression = {
          type: 'CallExpression',
          callee: {
            type: 'ArrowFunctionExpression',
            id: null,
            params: [condIdent],
            body: {
              type: 'SequenceExpression',
              expressions: [
                makeStepExpression(line, 'branch', vars, siteId, [boolCall]),
                condIdent
              ],
              start: 0,
              end: 0
            },
            expression: true,
            async: false,
            generator: false,
            start: 0,
            end: 0
          },
          arguments: [stmt.test],
          optional: false,
          start: 0,
          end: 0
        };

        stmt.test = wrappedTest;
        stmt.consequent = this.transformBlock(this.ensureBlock(stmt.consequent));
        if (stmt.alternate) {
          if (stmt.alternate.type === 'IfStatement') {
            const [transformedAlt] = this.transformStatement(stmt.alternate);
            if (transformedAlt) {
              stmt.alternate = transformedAlt;
            }
          } else {
            stmt.alternate = this.transformBlock(this.ensureBlock(stmt.alternate));
          }
        }
        return [stmt];
      }

      case 'BlockStatement':
        return [this.transformBlock(stmt)];

      case 'TryStatement': {
        stmt.block = this.transformBlock(stmt.block);
        if (stmt.handler) {
          const catchVars = extractPatternNames(stmt.handler.param);
          stmt.handler.body = this.transformBlock(stmt.handler.body, catchVars);
        }
        if (stmt.finalizer) {
          stmt.finalizer = this.transformBlock(stmt.finalizer);
        }
        return [stmt];
      }

      case 'SwitchStatement': {
        this.pushScope();
        for (const switchCase of stmt.cases) {
          switchCase.consequent = this.transformStatementList(switchCase.consequent);
        }
        this.popScope();
        return [stmt];
      }

      // TODO(v1): instrument ReturnStatement ('return') and function bodies
      default:
        return [stmt];
    }
  }
}

export function instrument(source: string): InstrumentResult {
  let program: acorn.Program;
  try {
    program = acorn.parse(source, {
      ecmaVersion: 'latest',
      locations: true,
      sourceType: 'script'
    });
  } catch (err: unknown) {
    const loc = (err as { loc?: { line?: number } }).loc;
    const line = typeof loc?.line === 'number' ? loc.line : 1;
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      errorStep: {
        seq: 1,
        line,
        kind: 'exception',
        changes: [],
        explain: `Syntax error on line ${line}: ${message}`
      }
    };
  }

  const instrumenter = new Instrumenter();
  const { code, sites } = instrumenter.instrumentProgram(program);
  return { ok: true, code, sites };
}
