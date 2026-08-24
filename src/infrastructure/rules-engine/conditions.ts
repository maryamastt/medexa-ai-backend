/**
 * Restricted condition DSL (Django conditions.py port).
 * Validate walks every node. Evaluate may short-circuit.
 */

export class ConditionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConditionError';
  }
}

export class ConditionSyntaxError extends ConditionError {
  constructor(message: string) {
    super(message);
    this.name = 'ConditionSyntaxError';
  }
}

export class ConditionEvaluationError extends ConditionError {
  constructor(message: string) {
    super(message);
    this.name = 'ConditionEvaluationError';
  }
}

export class ConditionSecurityError extends ConditionError {
  constructor(message: string) {
    super(message);
    this.name = 'ConditionSecurityError';
  }
}

type Token =
  | { kind: 'num'; value: number }
  | { kind: 'str'; value: string }
  | { kind: 'name'; value: string }
  | { kind: 'op'; value: string }
  | { kind: 'punct'; value: string }
  | { kind: 'eof' };

const OPS = ['==', '!=', '<=', '>=', 'not in', 'in', 'and', 'or', 'not', '<', '>'];

function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const s = src;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) {
      i += 1;
      continue;
    }
    if (s.slice(i, i + 6) === 'not in' && (i + 6 === s.length || /[\s(]/.test(s[i + 6] ?? ''))) {
      tokens.push({ kind: 'op', value: 'not in' });
      i += 6;
      continue;
    }
    if (s.slice(i, i + 3) === 'and' && (i + 3 === s.length || /[\s(]/.test(s[i + 3] ?? ''))) {
      tokens.push({ kind: 'op', value: 'and' });
      i += 3;
      continue;
    }
    if (s.slice(i, i + 2) === 'or' && (i + 2 === s.length || /[\s(]/.test(s[i + 2] ?? ''))) {
      tokens.push({ kind: 'op', value: 'or' });
      i += 2;
      continue;
    }
    if (s.slice(i, i + 3) === 'not' && (i + 3 === s.length || /[\s(]/.test(s[i + 3] ?? ''))) {
      tokens.push({ kind: 'op', value: 'not' });
      i += 3;
      continue;
    }
    if (s.slice(i, i + 2) === 'in' && (i + 2 === s.length || /[\s([]/.test(s[i + 2] ?? ''))) {
      tokens.push({ kind: 'op', value: 'in' });
      i += 2;
      continue;
    }
    if (s.slice(i, i + 2) === '==' || s.slice(i, i + 2) === '!=' || s.slice(i, i + 2) === '<=' || s.slice(i, i + 2) === '>=') {
      tokens.push({ kind: 'op', value: s.slice(i, i + 2) });
      i += 2;
      continue;
    }
    if (c === '<' || c === '>') {
      tokens.push({ kind: 'op', value: c });
      i += 1;
      continue;
    }
    if ('()[],'.includes(c)) {
      tokens.push({ kind: 'punct', value: c });
      i += 1;
      continue;
    }
    if (c === '"' || c === "'") {
      const quote = c;
      i += 1;
      let out = '';
      while (i < s.length && s[i] !== quote) {
        if (s[i] === '\\' && i + 1 < s.length) {
          out += s[i + 1];
          i += 2;
          continue;
        }
        out += s[i];
        i += 1;
      }
      if (i >= s.length) throw new ConditionSyntaxError('Unterminated string');
      i += 1;
      tokens.push({ kind: 'str', value: out });
      continue;
    }
    if (c === '-' || (c >= '0' && c <= '9')) {
      const m = s.slice(i).match(/^-?\d+(\.\d+)?/);
      if (!m) throw new ConditionSyntaxError(`Unexpected '${c}'`);
      tokens.push({ kind: 'num', value: Number(m[0]) });
      i += m[0].length;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = s.slice(i).match(/^[A-Za-z_][A-Za-z0-9_]*/);
      tokens.push({ kind: 'name', value: m![0] });
      i += m![0].length;
      continue;
    }
    if (c === '.') {
      tokens.push({ kind: 'punct', value: '.' });
      i += 1;
      continue;
    }
    throw new ConditionSyntaxError(`Unexpected '${c}'`);
  }
  tokens.push({ kind: 'eof' });
  return tokens;
}

type Expr =
  | { t: 'const'; v: unknown }
  | { t: 'name'; path: string[] }
  | { t: 'list'; items: Expr[] }
  | { t: 'not'; inner: Expr }
  | { t: 'and'; left: Expr; right: Expr }
  | { t: 'or'; left: Expr; right: Expr }
  | { t: 'cmp'; chain: { op: string; right: Expr }[]; left: Expr }
  | { t: 'in'; left: Expr; right: Expr; negated: boolean };

class Parser {
  i = 0;
  constructor(private tokens: Token[]) {}

  peek(): Token {
    return this.tokens[this.i]!;
  }

  take(): Token {
    const t = this.tokens[this.i]!;
    this.i += 1;
    return t;
  }

  parse(): Expr {
    if (this.peek().kind === 'eof') {
      throw new ConditionSyntaxError('Empty condition');
    }
    const e = this.parseOr();
    if (this.peek().kind !== 'eof') {
      throw new ConditionSyntaxError('Trailing tokens');
    }
    return e;
  }

  parseOr(): Expr {
    let left = this.parseAnd();
    while (this.peek().kind === 'op' && (this.peek() as { value: string }).value === 'or') {
      this.take();
      left = { t: 'or', left, right: this.parseAnd() };
    }
    return left;
  }

  parseAnd(): Expr {
    let left = this.parseNot();
    while (this.peek().kind === 'op' && (this.peek() as { value: string }).value === 'and') {
      this.take();
      left = { t: 'and', left, right: this.parseNot() };
    }
    return left;
  }

  parseNot(): Expr {
    if (this.peek().kind === 'op' && (this.peek() as { value: string }).value === 'not') {
      this.take();
      return { t: 'not', inner: this.parseNot() };
    }
    return this.parseCmp();
  }

  parseCmp(): Expr {
    const left = this.parsePrimary();
    if (this.peek().kind === 'punct' && (this.peek() as { value: string }).value === '(') {
      throw new ConditionSecurityError('Call is not an allowed condition construct');
    }
    const p = this.peek();
    if (p.kind === 'op' && (p.value === 'in' || p.value === 'not in')) {
      const negated = p.value === 'not in';
      this.take();
      return { t: 'in', left, right: this.parsePrimary(), negated };
    }
    const chain: { op: string; right: Expr }[] = [];
    while (
      this.peek().kind === 'op' &&
      ['==', '!=', '<', '>', '<=', '>='].includes((this.peek() as { value: string }).value)
    ) {
      const op = (this.take() as { value: string }).value;
      chain.push({ op, right: this.parsePrimary() });
    }
    if (chain.length === 0) return left;
    return { t: 'cmp', left, chain };
  }

  parsePrimary(): Expr {
    const t = this.peek();
    if (t.kind === 'punct' && t.value === '(') {
      this.take();
      if (this.peek().kind === 'punct' && (this.peek() as { value: string }).value === ')') {
        this.take();
        return { t: 'list', items: [] };
      }
      const first = this.parseOr();
      if (this.peek().kind === 'punct' && (this.peek() as { value: string }).value === ',') {
        const items: Expr[] = [first];
        while (this.peek().kind === 'punct' && (this.peek() as { value: string }).value === ',') {
          this.take();
          if (this.peek().kind === 'punct' && (this.peek() as { value: string }).value === ')') break;
          items.push(this.parsePrimary());
        }
        const close = this.take();
        if (close.kind !== 'punct' || close.value !== ')') {
          throw new ConditionSyntaxError('Expected )');
        }
        return { t: 'list', items };
      }
      const close = this.take();
      if (close.kind !== 'punct' || close.value !== ')') {
        throw new ConditionSyntaxError('Expected )');
      }
      return first;
    }
    if (t.kind === 'punct' && t.value === '[') {
      return this.parseList();
    }
    if (t.kind === 'num') {
      this.take();
      return { t: 'const', v: t.value };
    }
    if (t.kind === 'str') {
      this.take();
      return { t: 'const', v: t.value };
    }
    if (t.kind === 'name') {
      if (t.value === 'True' || t.value === 'true') {
        this.take();
        return { t: 'const', v: true };
      }
      if (t.value === 'False' || t.value === 'false') {
        this.take();
        return { t: 'const', v: false };
      }
      if (t.value === 'None') {
        this.take();
        return { t: 'const', v: null };
      }
      return { t: 'name', path: this.parsePath() };
    }
    throw new ConditionSyntaxError('Expected value');
  }

  parseList(): Expr {
    const open = this.take();
    const close = open.kind === 'punct' && open.value === '[' ? ']' : ')';
    const items: Expr[] = [];
    if (this.peek().kind === 'punct' && (this.peek() as { value: string }).value === close) {
      this.take();
      return { t: 'list', items };
    }
    items.push(this.parsePrimary());
    while (this.peek().kind === 'punct' && (this.peek() as { value: string }).value === ',') {
      this.take();
      if (this.peek().kind === 'punct' && (this.peek() as { value: string }).value === close) break;
      items.push(this.parsePrimary());
    }
    const c = this.take();
    if (c.kind !== 'punct' || c.value !== close) throw new ConditionSyntaxError(`Expected ${close}`);
    return { t: 'list', items };
  }

  parsePath(): string[] {
    const first = this.take();
    if (first.kind !== 'name') throw new ConditionSyntaxError('Expected name');
    const path = [first.value];
    while (this.peek().kind === 'punct' && (this.peek() as { value: string }).value === '.') {
      this.take();
      const n = this.take();
      if (n.kind !== 'name') throw new ConditionSyntaxError('Expected name after .');
      path.push(n.value);
    }
    return path;
  }
}

function walkValidate(e: Expr): void {
  switch (e.t) {
    case 'const':
      if (typeof e.v === 'number' && !Number.isFinite(e.v)) {
        throw new ConditionSyntaxError('Invalid number');
      }
      return;
    case 'name':
      if (e.path.length === 0) throw new ConditionSyntaxError('Empty path');
      if (e.path.some((part) => part.includes('__'))) {
        throw new ConditionSecurityError(`dunder lookup is not allowed: ${e.path.join('.')}`);
      }
      return;
    case 'list':
      e.items.forEach(walkValidate);
      return;
    case 'not':
      walkValidate(e.inner);
      return;
    case 'and':
    case 'or':
      walkValidate(e.left);
      walkValidate(e.right);
      return;
    case 'cmp':
      walkValidate(e.left);
      e.chain.forEach((c) => walkValidate(c.right));
      return;
    case 'in':
      walkValidate(e.left);
      walkValidate(e.right);
      return;
  }
}

function lookup(path: string[], ctx: Record<string, unknown>): unknown {
  let cur: unknown = ctx;
  const soFar: string[] = [];
  for (const part of path) {
    soFar.push(part);
    if (cur === null || cur === undefined || typeof cur !== 'object') {
      throw new ConditionEvaluationError(`Missing fact: ${soFar.join('.')}`);
    }
    if (!(part in (cur as object))) {
      throw new ConditionEvaluationError(`Missing fact: ${soFar.join('.')}`);
    }
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function evalExpr(e: Expr, ctx: Record<string, unknown>): unknown {
  switch (e.t) {
    case 'const':
      return e.v;
    case 'name':
      return lookup(e.path, ctx);
    case 'list':
      return e.items.map((i) => evalExpr(i, ctx));
    case 'not':
      return !asBool(evalExpr(e.inner, ctx));
    case 'and': {
      const l = asBool(evalExpr(e.left, ctx));
      if (!l) return false;
      return asBool(evalExpr(e.right, ctx));
    }
    case 'or': {
      const l = asBool(evalExpr(e.left, ctx));
      if (l) return true;
      return asBool(evalExpr(e.right, ctx));
    }
    case 'cmp': {
      let left = evalExpr(e.left, ctx);
      for (const step of e.chain) {
        const right = evalExpr(step.right, ctx);
        if (!compare(left, step.op, right)) return false;
        left = right;
      }
      return true;
    }
    case 'in': {
      const left = evalExpr(e.left, ctx);
      const right = evalExpr(e.right, ctx);
      if (!Array.isArray(right)) {
        throw new ConditionEvaluationError('in/not in requires a list');
      }
      const hit = right.some((x) => Object.is(x, left) || x === left);
      return e.negated ? !hit : hit;
    }
  }
}

function asBool(v: unknown): boolean {
  return Boolean(v);
}

function compare(a: unknown, op: string, b: unknown): boolean {
  switch (op) {
    case '==':
      return a === b;
    case '!=':
      return a !== b;
    case '<':
      return (a as number) < (b as number);
    case '>':
      return (a as number) > (b as number);
    case '<=':
      return (a as number) <= (b as number);
    case '>=':
      return (a as number) >= (b as number);
    default:
      throw new ConditionSyntaxError(`Unsupported operator ${op}`);
  }
}

function parse(condition: string): Expr {
  const trimmed = condition.trim();
  if (!trimmed) throw new ConditionSyntaxError('Empty condition');
  try {
    return new Parser(tokenize(trimmed)).parse();
  } catch (err) {
    if (err instanceof ConditionError) throw err;
    throw new ConditionSyntaxError(String(err));
  }
}

export function validateCondition(condition: string): string | null {
  const trimmed = condition.trim();
  if (!trimmed) return null;
  try {
    const ast = parse(trimmed);
    walkValidate(ast);
    return null;
  } catch (err) {
    if (err instanceof ConditionError) return err.message;
    return String(err);
  }
}

export function evaluateCondition(condition: string, context: Record<string, unknown>): boolean {
  const trimmed = condition.trim();
  if (!trimmed) return true;
  const ast = parse(trimmed);
  walkValidate(ast);
  return asBool(evalExpr(ast, context));
}

export function assertValidCondition(condition: string): void {
  const trimmed = condition.trim();
  if (!trimmed) return;
  const ast = parse(trimmed);
  walkValidate(ast);
}

void OPS;
