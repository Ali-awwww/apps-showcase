import fs from 'node:fs';

export interface SimTimestamp {
  readonly __isTimestamp: true;
  readonly ms: number;
}

export function simTimestamp(ms: number): SimTimestamp {
  return { __isTimestamp: true, ms };
}

function isSimTimestamp(val: unknown): val is SimTimestamp {
  return (
    typeof val === 'object' &&
    val !== null &&
    (val as { __isTimestamp?: unknown }).__isTimestamp === true
  );
}

export interface SimAuth {
  uid: string;
  token?: Record<string, unknown>;
}

type OpKind = 'get' | 'list' | 'create' | 'update' | 'delete';

type ExprNode =
  | { kind: 'lit'; value: unknown }
  | { kind: 'ident'; name: string }
  | { kind: 'list'; items: ExprNode[] }
  | { kind: 'path'; segments: PathSegmentPart[][] }
  | { kind: 'unary'; op: '!'; arg: ExprNode }
  | { kind: 'binary'; op: string; left: ExprNode; right: ExprNode }
  | { kind: 'ternary'; cond: ExprNode; whenTrue: ExprNode; whenFalse: ExprNode }
  | { kind: 'is'; target: ExprNode; typeName: string }
  | { kind: 'member'; target: ExprNode; prop: string }
  | { kind: 'index'; target: ExprNode; index: ExprNode }
  | { kind: 'call'; callee: ExprNode; args: ExprNode[] };

type PathSegmentPart =
  | { kind: 'text'; value: string }
  | { kind: 'interp'; expr: ExprNode };

interface FunctionDef {
  name: string;
  params: string[];
  body: ExprNode;
}

interface AllowRule {
  ops: OpKind[];
  condition: ExprNode;
}

interface MatchSegment {
  name: string;
  isParam: boolean;
  recursive: boolean;
}

interface MatchNode {
  segments: MatchSegment[];
  functions: Map<string, FunctionDef>;
  allows: AllowRule[];
  children: MatchNode[];
}

interface Token {
  type: 'ident' | 'number' | 'string' | 'op' | 'punct' | 'eof';
  value: string;
  pos: number;
}

function stripLineComments(src: string): string {
  let out = '';
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inSingle) {
      out += ch;
      if (ch === '\\' && i + 1 < src.length) {
        out += src[++i];
      } else if (ch === "'") {
        inSingle = false;
      }
      continue;
    }
    if (inDouble) {
      out += ch;
      if (ch === '\\' && i + 1 < src.length) {
        out += src[++i];
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      out += ch;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      out += ch;
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    out += ch;
  }
  return out;
}

class RulesParser {
  private readonly src: string;
  private pos = 0;

  constructor(rawSrc: string) {
    this.src = stripLineComments(rawSrc);
  }

  private skipWs(): void {
    while (this.pos < this.src.length && /\s/.test(this.src[this.pos])) {
      this.pos++;
    }
  }

  private peekToken(): Token {
    const saved = this.pos;
    const tok = this.nextToken();
    this.pos = saved;
    return tok;
  }

  private nextToken(): Token {
    this.skipWs();
    if (this.pos >= this.src.length) {
      return { type: 'eof', value: '', pos: this.pos };
    }
    const start = this.pos;
    const ch = this.src[this.pos];

    // Two-char operators
    const two = this.src.slice(this.pos, this.pos + 2);
    if (
      two === '&&' ||
      two === '||' ||
      two === '==' ||
      two === '!=' ||
      two === '<=' ||
      two === '>='
    ) {
      this.pos += 2;
      return { type: 'op', value: two, pos: start };
    }

    if (ch === "'" || ch === '"') {
      const quote = ch;
      this.pos++;
      let str = '';
      while (this.pos < this.src.length && this.src[this.pos] !== quote) {
        const c = this.src[this.pos];
        if (c === '\\' && this.pos + 1 < this.src.length) {
          const next = this.src[this.pos + 1];
          if (next === 'n') str += '\n';
          else if (next === 't') str += '\t';
          else if (next === 'r') str += '\r';
          else str += next;
          this.pos += 2;
        } else {
          str += c;
          this.pos++;
        }
      }
      this.pos++; // closing quote
      return { type: 'string', value: str, pos: start };
    }

    if (/[0-9]/.test(ch)) {
      let num = '';
      while (this.pos < this.src.length && /[0-9.]/.test(this.src[this.pos])) {
        num += this.src[this.pos++];
      }
      return { type: 'number', value: num, pos: start };
    }

    if (/[a-zA-Z_]/.test(ch)) {
      let id = '';
      while (this.pos < this.src.length && /[a-zA-Z0-9_]/.test(this.src[this.pos])) {
        id += this.src[this.pos++];
      }
      return { type: 'ident', value: id, pos: start };
    }

    if ('{}()[];,:.?'.includes(ch)) {
      this.pos++;
      return { type: 'punct', value: ch, pos: start };
    }

    if ('!<>=+-*/'.includes(ch)) {
      this.pos++;
      return { type: 'op', value: ch, pos: start };
    }

    throw new Error(`Unexpected character '${ch}' at position ${start}`);
  }

  private expect(value: string): void {
    const tok = this.nextToken();
    if (tok.value !== value) {
      throw new Error(
        `Expected '${value}' at pos ${tok.pos}, got '${tok.value}' (${tok.type})`
      );
    }
  }

  parseRootMatch(): MatchNode {
    // Expect rules_version = '2'; service cloud.firestore { match /databases/{database}/documents { ... } }
    const tok1 = this.nextToken();
    if (tok1.value === 'rules_version') {
      this.expect('=');
      this.nextToken(); // '2'
      this.expect(';');
    } else {
      this.pos = tok1.pos;
    }

    const srv = this.nextToken();
    if (srv.value !== 'service') {
      throw new Error(`Expected 'service', got '${srv.value}'`);
    }
    // cloud.firestore
    this.nextToken();
    if (this.peekToken().value === '.') {
      this.nextToken();
      this.nextToken();
    }
    this.expect('{');
    this.expect('match');
    const dbMatch = this.parseMatchBlock();
    this.expect('}'); // end service
    return dbMatch;
  }

  private parseMatchSegments(): MatchSegment[] {
    this.skipWs();
    const segments: MatchSegment[] = [];
    while (this.pos < this.src.length && this.src[this.pos] === '/') {
      this.pos++; // skip /
      if (this.src[this.pos] === '{') {
        this.pos++;
        let raw = '';
        while (this.pos < this.src.length && this.src[this.pos] !== '}') {
          raw += this.src[this.pos++];
        }
        this.pos++; // skip }
        const recursive = raw.endsWith('=**');
        const name = recursive ? raw.slice(0, -3) : raw;
        segments.push({ name, isParam: true, recursive });
      } else {
        let name = '';
        while (
          this.pos < this.src.length &&
          !/[\/\s{]/.test(this.src[this.pos])
        ) {
          name += this.src[this.pos++];
        }
        segments.push({ name, isParam: false, recursive: false });
      }
      this.skipWs();
      if (this.src[this.pos] === '{') break;
    }
    return segments;
  }

  private parseMatchBlock(): MatchNode {
    const segments = this.parseMatchSegments();
    this.expect('{');
    const node: MatchNode = {
      segments,
      functions: new Map(),
      allows: [],
      children: [],
    };

    while (true) {
      const peek = this.peekToken();
      if (peek.value === '}' || peek.type === 'eof') {
        this.nextToken();
        break;
      }
      if (peek.value === 'function') {
        this.nextToken();
        const fn = this.parseFunctionDef();
        node.functions.set(fn.name, fn);
      } else if (peek.value === 'allow') {
        this.nextToken();
        node.allows.push(this.parseAllowRule());
      } else if (peek.value === 'match') {
        this.nextToken();
        node.children.push(this.parseMatchBlock());
      } else {
        throw new Error(`Unexpected token in match block: '${peek.value}'`);
      }
    }

    return node;
  }

  private parseFunctionDef(): FunctionDef {
    const nameTok = this.nextToken();
    const params: string[] = [];
    this.expect('(');
    if (this.peekToken().value !== ')') {
      while (true) {
        params.push(this.nextToken().value);
        if (this.peekToken().value === ',') {
          this.nextToken();
        } else {
          break;
        }
      }
    }
    this.expect(')');
    this.expect('{');
    this.expect('return');
    const body = this.parseExpr();
    this.expect(';');
    this.expect('}');
    return { name: nameTok.value, params, body };
  }

  private parseAllowRule(): AllowRule {
    const rawOps: string[] = [];
    while (true) {
      rawOps.push(this.nextToken().value);
      if (this.peekToken().value === ',') {
        this.nextToken();
      } else {
        break;
      }
    }
    this.expect(':');
    this.expect('if');
    const condition = this.parseExpr();
    this.expect(';');

    const ops: OpKind[] = [];
    for (const op of rawOps) {
      if (op === 'read') ops.push('get', 'list');
      else if (op === 'write') ops.push('create', 'update', 'delete');
      else ops.push(op as OpKind);
    }
    return { ops, condition };
  }

  private parseExpr(): ExprNode {
    return this.parseTernary();
  }

  private parseTernary(): ExprNode {
    const cond = this.parseOr();
    if (this.peekToken().value === '?') {
      this.nextToken();
      const whenTrue = this.parseExpr();
      this.expect(':');
      const whenFalse = this.parseExpr();
      return { kind: 'ternary', cond, whenTrue, whenFalse };
    }
    return cond;
  }

  private parseOr(): ExprNode {
    let left = this.parseAnd();
    while (this.peekToken().value === '||') {
      this.nextToken();
      const right = this.parseAnd();
      left = { kind: 'binary', op: '||', left, right };
    }
    return left;
  }

  private parseAnd(): ExprNode {
    let left = this.parseEquality();
    while (this.peekToken().value === '&&') {
      this.nextToken();
      const right = this.parseEquality();
      left = { kind: 'binary', op: '&&', left, right };
    }
    return left;
  }

  private parseEquality(): ExprNode {
    let left = this.parseRelational();
    while (
      this.peekToken().value === '==' ||
      this.peekToken().value === '!='
    ) {
      const op = this.nextToken().value;
      const right = this.parseRelational();
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  private parseRelational(): ExprNode {
    let left = this.parseUnary();
    while (true) {
      const tok = this.peekToken();
      if (tok.value === 'in') {
        this.nextToken();
        const right = this.parseUnary();
        left = { kind: 'binary', op: 'in', left, right };
      } else if (tok.value === 'is') {
        this.nextToken();
        const typeTok = this.nextToken();
        left = { kind: 'is', target: left, typeName: typeTok.value };
      } else if (
        tok.value === '<' ||
        tok.value === '<=' ||
        tok.value === '>' ||
        tok.value === '>='
      ) {
        this.nextToken();
        const right = this.parseUnary();
        left = { kind: 'binary', op: tok.value, left, right };
      } else {
        break;
      }
    }
    return left;
  }

  private parseUnary(): ExprNode {
    if (this.peekToken().value === '!') {
      this.nextToken();
      return { kind: 'unary', op: '!', arg: this.parseUnary() };
    }
    return this.parsePostfix();
  }

  private parsePostfix(): ExprNode {
    let expr = this.parsePrimary();
    while (true) {
      const tok = this.peekToken();
      if (tok.value === '.') {
        this.nextToken();
        const propTok = this.nextToken();
        expr = { kind: 'member', target: expr, prop: propTok.value };
      } else if (tok.value === '[') {
        this.nextToken();
        const index = this.parseExpr();
        this.expect(']');
        expr = { kind: 'index', target: expr, index };
      } else if (tok.value === '(') {
        this.nextToken();
        const args: ExprNode[] = [];
        if (this.peekToken().value !== ')') {
          while (true) {
            args.push(this.parseExpr());
            if (this.peekToken().value === ',') {
              this.nextToken();
            } else {
              break;
            }
          }
        }
        this.expect(')');
        expr = { kind: 'call', callee: expr, args };
      } else {
        break;
      }
    }
    return expr;
  }

  private parsePathLiteral(): ExprNode {
    const segments: PathSegmentPart[][] = [];
    while (this.pos < this.src.length && this.src[this.pos] === '/') {
      this.pos++; // skip /
      const parts: PathSegmentPart[] = [];
      let textBuf = '';
      while (
        this.pos < this.src.length &&
        !/[\/,\s)]/.test(this.src[this.pos])
      ) {
        if (this.src[this.pos] === '$' && this.src[this.pos + 1] === '(') {
          if (textBuf) {
            parts.push({ kind: 'text', value: textBuf });
            textBuf = '';
          }
          this.pos += 2; // skip $(
          const inner = this.parseExpr();
          this.expect(')');
          parts.push({ kind: 'interp', expr: inner });
        } else {
          textBuf += this.src[this.pos++];
        }
      }
      if (textBuf) {
        parts.push({ kind: 'text', value: textBuf });
      }
      segments.push(parts);
    }
    return { kind: 'path', segments };
  }

  private parsePrimary(): ExprNode {
    this.skipWs();
    if (this.pos < this.src.length && this.src[this.pos] === '/') {
      return this.parsePathLiteral();
    }

    const tok = this.nextToken();
    if (tok.value === '(') {
      const expr = this.parseExpr();
      this.expect(')');
      return expr;
    }
    if (tok.value === '[') {
      const items: ExprNode[] = [];
      if (this.peekToken().value !== ']') {
        while (true) {
          items.push(this.parseExpr());
          if (this.peekToken().value === ',') {
            this.nextToken();
          } else {
            break;
          }
        }
      }
      this.expect(']');
      return { kind: 'list', items };
    }
    if (tok.type === 'string') {
      return { kind: 'lit', value: tok.value };
    }
    if (tok.type === 'number') {
      return { kind: 'lit', value: Number(tok.value) };
    }
    if (tok.type === 'ident') {
      if (tok.value === 'true') return { kind: 'lit', value: true };
      if (tok.value === 'false') return { kind: 'lit', value: false };
      if (tok.value === 'null') return { kind: 'lit', value: null };
      return { kind: 'ident', name: tok.value };
    }

    throw new Error(`Unexpected token '${tok.value}' (${tok.type}) at ${tok.pos}`);
  }
}

function matchPathAgainstPattern(
  docSegments: string[],
  pattern: MatchSegment[]
): { matched: boolean; params: Record<string, string>; remaining: string[] } {
  const params: Record<string, string> = {};
  if (pattern.length === 0) {
    return { matched: true, params, remaining: docSegments };
  }
  const last = pattern[pattern.length - 1];
  if (last.recursive) {
    if (docSegments.length < pattern.length - 1) {
      return { matched: false, params, remaining: [] };
    }
    for (let i = 0; i < pattern.length - 1; i++) {
      const seg = pattern[i];
      if (seg.isParam) params[seg.name] = docSegments[i];
      else if (seg.name !== docSegments[i]) {
        return { matched: false, params, remaining: [] };
      }
    }
    params[last.name] = docSegments.slice(pattern.length - 1).join('/');
    return { matched: true, params, remaining: [] };
  }

  if (docSegments.length < pattern.length) {
    return { matched: false, params, remaining: [] };
  }
  for (let i = 0; i < pattern.length; i++) {
    const seg = pattern[i];
    if (seg.isParam) {
      params[seg.name] = docSegments[i];
    } else if (seg.name !== docSegments[i]) {
      return { matched: false, params, remaining: [] };
    }
  }
  return {
    matched: true,
    params,
    remaining: docSegments.slice(pattern.length),
  };
}

class RulesListWrapper {
  constructor(readonly items: unknown[]) {}

  size(): number {
    return this.items.length;
  }

  hasAll(required: unknown): boolean {
    const list = unwrapList(required);
    return list.every((req) => this.items.some((x) => rulesEqual(x, req)));
  }

  hasOnly(allowed: unknown): boolean {
    const list = unwrapList(allowed);
    return this.items.every((item) => list.some((a) => rulesEqual(item, a)));
  }
}

class RulesMapDiffWrapper {
  constructor(
    private readonly nextData: Record<string, unknown>,
    private readonly prevData: Record<string, unknown>
  ) {}

  affectedKeys(): RulesListWrapper {
    const allKeys = new Set([
      ...Object.keys(this.nextData),
      ...Object.keys(this.prevData),
    ]);
    const changed: string[] = [];
    for (const k of allKeys) {
      const inNext = k in this.nextData;
      const inPrev = k in this.prevData;
      if (inNext !== inPrev || !rulesEqual(this.nextData[k], this.prevData[k])) {
        changed.push(k);
      }
    }
    return new RulesListWrapper(changed);
  }
}

class RulesMapWrapper {
  constructor(readonly raw: Record<string, unknown>) {}

  keys(): RulesListWrapper {
    return new RulesListWrapper(Object.keys(this.raw));
  }

  diff(other: unknown): RulesMapDiffWrapper {
    const prev =
      other instanceof RulesMapWrapper
        ? other.raw
        : typeof other === 'object' && other !== null
          ? (other as Record<string, unknown>)
          : {};
    return new RulesMapDiffWrapper(this.raw, prev);
  }

  get(key: string): unknown {
    return wrapValue(this.raw[key]);
  }
}

function unwrapList(val: unknown): unknown[] {
  if (val instanceof RulesListWrapper) return val.items;
  if (Array.isArray(val)) return val;
  throw new Error('Expected list value');
}

function unwrapPlain(val: unknown): unknown {
  if (val instanceof RulesMapWrapper) return val.raw;
  if (val instanceof RulesListWrapper) return val.items;
  return val;
}

function wrapValue(val: unknown): unknown {
  if (val === undefined) return null;
  if (val === null) return null;
  if (isSimTimestamp(val)) return val;
  if (val instanceof RulesMapWrapper || val instanceof RulesListWrapper) return val;
  if (Array.isArray(val)) return new RulesListWrapper(val.map(wrapValue));
  if (typeof val === 'object') return new RulesMapWrapper(val as Record<string, unknown>);
  return val;
}

function rulesEqual(a: unknown, b: unknown): boolean {
  const ua = unwrapPlain(a);
  const ub = unwrapPlain(b);
  if (isSimTimestamp(ua) && isSimTimestamp(ub)) {
    return ua.ms === ub.ms;
  }
  if (Array.isArray(ua) && Array.isArray(ub)) {
    return (
      ua.length === ub.length && ua.every((v, idx) => rulesEqual(v, ub[idx]))
    );
  }
  if (
    typeof ua === 'object' &&
    ua !== null &&
    typeof ub === 'object' &&
    ub !== null &&
    !isSimTimestamp(ua) &&
    !isSimTimestamp(ub)
  ) {
    const ka = Object.keys(ua as Record<string, unknown>);
    const kb = Object.keys(ub as Record<string, unknown>);
    return (
      ka.length === kb.length &&
      ka.every(
        (k) =>
          k in (ub as Record<string, unknown>) &&
          rulesEqual(
            (ua as Record<string, unknown>)[k],
            (ub as Record<string, unknown>)[k]
          )
      )
    );
  }
  return ua === ub;
}

interface EvalScope {
  database: string;
  request: {
    auth: SimAuth | null;
    resource: { data: Record<string, unknown> } | null;
    time: SimTimestamp;
  };
  resource: { data: Record<string, unknown> } | null;
  params: Record<string, string>;
  functions: Map<string, FunctionDef>;
  beforeDocs: Map<string, Record<string, unknown>>;
  afterDocs: Map<string, Record<string, unknown>>;
  locals: Map<string, unknown>;
}

function normalizeDocRefPath(rawPath: string): string {
  const cleaned = rawPath.replace(/^\/+/, '');
  const prefix = 'databases/';
  if (!cleaned.startsWith(prefix)) {
    return cleaned;
  }
  const rest = cleaned.slice(prefix.length);
  const parts = rest.split('/');
  // databases/<db>/documents/... -> ...
  if (parts.length >= 3 && parts[1] === 'documents') {
    return parts.slice(2).join('/');
  }
  return cleaned;
}

function evalExpr(node: ExprNode, scope: EvalScope): unknown {
  switch (node.kind) {
    case 'lit':
      return node.value;
    case 'ident': {
      if (scope.locals.has(node.name)) return scope.locals.get(node.name);
      if (node.name in scope.params) return scope.params[node.name];
      if (node.name === 'database') return scope.database;
      if (node.name === 'request') {
        return {
          auth: scope.request.auth,
          resource: scope.request.resource
            ? { data: new RulesMapWrapper(scope.request.resource.data) }
            : null,
          time: scope.request.time,
        };
      }
      if (node.name === 'resource') {
        return scope.resource
          ? { data: new RulesMapWrapper(scope.resource.data) }
          : null;
      }
      if (scope.functions.has(node.name)) {
        return { __fn: scope.functions.get(node.name)! };
      }
      return null;
    }
    case 'list':
      return new RulesListWrapper(node.items.map((item) => evalExpr(item, scope)));
    case 'path': {
      const segs = node.segments.map((parts) =>
        parts
          .map((p) =>
            p.kind === 'text' ? p.value : String(evalExpr(p.expr, scope))
          )
          .join('')
      );
      return '/' + segs.join('/');
    }
    case 'unary': {
      const v = evalExpr(node.arg, scope);
      return !Boolean(v);
    }
    case 'binary': {
      if (node.op === '&&') {
        return Boolean(evalExpr(node.left, scope)) && Boolean(evalExpr(node.right, scope));
      }
      if (node.op === '||') {
        return Boolean(evalExpr(node.left, scope)) || Boolean(evalExpr(node.right, scope));
      }
      const left = evalExpr(node.left, scope);
      const right = evalExpr(node.right, scope);
      switch (node.op) {
        case '==':
          return rulesEqual(left, right);
        case '!=':
          return !rulesEqual(left, right);
        case '<':
          return Number(left) < Number(right);
        case '<=':
          return Number(left) <= Number(right);
        case '>':
          return Number(left) > Number(right);
        case '>=':
          return Number(left) >= Number(right);
        case 'in': {
          if (right instanceof RulesMapWrapper) {
            return typeof left === 'string' && Object.prototype.hasOwnProperty.call(right.raw, left);
          }
          if (right instanceof RulesListWrapper) {
            return right.items.some((item) => rulesEqual(left, item));
          }
          if (Array.isArray(right)) {
            return right.some((item) => rulesEqual(left, item));
          }
          if (typeof right === 'object' && right !== null && typeof left === 'string') {
            return Object.prototype.hasOwnProperty.call(right, left);
          }
          return false;
        }
        default:
          throw new Error(`Unsupported binary op: ${node.op}`);
      }
    }
    case 'ternary': {
      return Boolean(evalExpr(node.cond, scope))
        ? evalExpr(node.whenTrue, scope)
        : evalExpr(node.whenFalse, scope);
    }
    case 'is': {
      const val = unwrapPlain(evalExpr(node.target, scope));
      switch (node.typeName) {
        case 'string':
          return typeof val === 'string';
        case 'bool':
          return typeof val === 'boolean';
        case 'list':
          return Array.isArray(val);
        case 'timestamp':
          return isSimTimestamp(val);
        case 'int':
        case 'number':
          return typeof val === 'number';
        case 'map':
          return typeof val === 'object' && val !== null && !Array.isArray(val) && !isSimTimestamp(val);
        default:
          return false;
      }
    }
    case 'member': {
      const target = evalExpr(node.target, scope);
      if (target instanceof RulesMapWrapper) {
        // Check if property is a known method on RulesMapWrapper ONLY if it is in the class prototype? No: .keys() / .diff()
        if (node.prop === 'keys' || node.prop === 'diff') {
          return (...args: unknown[]) =>
            node.prop === 'keys'
              ? target.keys()
              : target.diff(args[0]);
        }
        return target.get(node.prop);
      }
      if (target instanceof RulesListWrapper) {
        if (
          node.prop === 'size' ||
          node.prop === 'hasAll' ||
          node.prop === 'hasOnly'
        ) {
          return (...args: unknown[]) => {
            if (node.prop === 'size') return target.size();
            if (node.prop === 'hasAll') return target.hasAll(args[0]);
            return target.hasOnly(args[0]);
          };
        }
        return null;
      }
      if (target instanceof RulesMapDiffWrapper) {
        if (node.prop === 'affectedKeys') {
          return () => target.affectedKeys();
        }
        return null;
      }
      if (typeof target === 'string') {
        if (node.prop === 'size') return () => target.length;
        if (node.prop === 'matches') {
          return (pattern: unknown) => {
            if (typeof pattern !== 'string') return false;
            return new RegExp(pattern).test(target);
          };
        }
        return null;
      }
      if (target && typeof target === 'object') {
        const val = (target as Record<string, unknown>)[node.prop];
        return val === undefined ? null : wrapValue(val);
      }
      return null;
    }
    case 'index': {
      const target = evalExpr(node.target, scope);
      const idx = unwrapPlain(evalExpr(node.index, scope));
      if (target instanceof RulesListWrapper && typeof idx === 'number') {
        return target.items[idx] ?? null;
      }
      if (target instanceof RulesMapWrapper && typeof idx === 'string') {
        return target.get(idx);
      }
      return null;
    }
    case 'call': {
      // Built-in global Firestore functions: exists, get, existsAfter, getAfter
      if (node.callee.kind === 'ident') {
        const fnName = node.callee.name;
        if (fnName === 'exists' || fnName === 'existsAfter') {
          const docPath = normalizeDocRefPath(String(evalExpr(node.args[0], scope)));
          const store = fnName === 'exists' ? scope.beforeDocs : scope.afterDocs;
          return store.has(docPath);
        }
        if (fnName === 'get' || fnName === 'getAfter') {
          const docPath = normalizeDocRefPath(String(evalExpr(node.args[0], scope)));
          const store = fnName === 'get' ? scope.beforeDocs : scope.afterDocs;
          const docData = store.get(docPath);
          if (!docData) return null;
          return { data: new RulesMapWrapper(docData) };
        }
      }

      const calleeVal = evalExpr(node.callee, scope);
      const args = node.args.map((a) => evalExpr(a, scope));

      if (typeof calleeVal === 'function') {
        return calleeVal(...args);
      }
      if (
        calleeVal &&
        typeof calleeVal === 'object' &&
        '__fn' in (calleeVal as Record<string, unknown>)
      ) {
        const fn = (calleeVal as { __fn: FunctionDef }).__fn;
        const childLocals = new Map<string, unknown>();
        fn.params.forEach((param, idx) => {
          childLocals.set(param, args[idx]);
        });
        return evalExpr(fn.body, {
          ...scope,
          locals: childLocals,
        });
      }
      throw new Error(`Cannot call non-function callee: ${JSON.stringify(node.callee)}`);
    }
  }
}

export interface BatchWriteSpec {
  op: 'create' | 'update' | 'delete';
  path: string;
  data?: Record<string, unknown>;
}

export class FirestoreRulesEvaluator {
  private readonly dbMatch: MatchNode;

  constructor(rulesFilePath: string) {
    const raw = fs.readFileSync(rulesFilePath, 'utf-8');
    const parser = new RulesParser(raw);
    this.dbMatch = parser.parseRootMatch();
  }

  private collectAllowCandidates(
    docSegments: string[],
    op: OpKind
  ): Array<{
    condition: ExprNode;
    params: Record<string, string>;
    functions: Map<string, FunctionDef>;
  }> {
    const results: Array<{
      condition: ExprNode;
      params: Record<string, string>;
      functions: Map<string, FunctionDef>;
    }> = [];

    const walk = (
      node: MatchNode,
      remainingSegs: string[],
      accParams: Record<string, string>,
      accFns: Map<string, FunctionDef>
    ) => {
      const mergedFns = new Map(accFns);
      for (const [k, v] of node.functions.entries()) {
        mergedFns.set(k, v);
      }

      const m = matchPathAgainstPattern(remainingSegs, node.segments);
      if (!m.matched) return;
      const nextParams = { ...accParams, ...m.params };

      // Exact document match for this node (remaining == 0)
      if (m.remaining.length === 0) {
        for (const allow of node.allows) {
          if (allow.ops.includes(op)) {
            results.push({
              condition: allow.condition,
              params: nextParams,
              functions: mergedFns,
            });
          }
        }
      }

      for (const child of node.children) {
        walk(child, m.remaining, nextParams, mergedFns);
      }
    };

    for (const child of this.dbMatch.children) {
      walk(child, docSegments, {}, this.dbMatch.functions);
    }
    return results;
  }

  private evaluateCandidates(
    docPath: string,
    op: OpKind,
    opts: {
      auth: SimAuth | null;
      requestData: Record<string, unknown> | null;
      existingData: Record<string, unknown> | null;
      beforeDocs: Map<string, Record<string, unknown>>;
      afterDocs: Map<string, Record<string, unknown>>;
      nowMs: number;
    }
  ): boolean {
    const cleanPath = docPath.replace(/^\/+/, '');
    const segs = cleanPath.split('/').filter(Boolean);
    const candidates = this.collectAllowCandidates(segs, op);
    const nowTs = simTimestamp(opts.nowMs);

    for (const cand of candidates) {
      try {
        const res = evalExpr(cand.condition, {
          database: '(default)',
          request: {
            auth: opts.auth,
            resource: opts.requestData ? { data: opts.requestData } : null,
            time: nowTs,
          },
          resource: opts.existingData ? { data: opts.existingData } : null,
          params: cand.params,
          functions: cand.functions,
          beforeDocs: opts.beforeDocs,
          afterDocs: opts.afterDocs,
          locals: new Map(),
        });
        if (Boolean(res)) return true;
      } catch {
        // Runtime error (e.g., null access or missing key) rejects this branch in Firestore Rules.
      }
    }
    return false;
  }

  canGet(
    beforeDocs: Map<string, Record<string, unknown>>,
    path: string,
    auth: SimAuth | null,
    nowMs = 1700000000000
  ): boolean {
    const cleanPath = path.replace(/^\/+/, '');
    const existingData = beforeDocs.get(cleanPath) ?? null;
    return this.evaluateCandidates(cleanPath, 'get', {
      auth,
      requestData: null,
      existingData,
      beforeDocs,
      afterDocs: beforeDocs,
      nowMs,
    });
  }

  canList(
    beforeDocs: Map<string, Record<string, unknown>>,
    collectionPath: string,
    whereEq: Record<string, unknown>,
    auth: SimAuth | null,
    nowMs = 1700000000000
  ): boolean {
    const cleanCol = collectionPath.replace(/^\/+/, '');
    // 1. Static/query-level check: an arbitrary document in this collection matching `whereEq`
    //    (but with unconstrained other ownership fields) must still pass `allow list`.
    const probePath = `${cleanCol}/__probe_doc__`;
    const probeDoc: Record<string, unknown> = {
      name: 'probe',
      uid: '__other_user__',
      userId: '__other_user__',
      roomCode: '__unconstrained_code__',
      ...whereEq,
    };
    const queryPasses = this.evaluateCandidates(probePath, 'list', {
      auth,
      requestData: null,
      existingData: probeDoc,
      beforeDocs,
      afterDocs: beforeDocs,
      nowMs,
    });
    if (!queryPasses) {
      return false;
    }

    // 2. Also verify every existing doc in the collection matching `whereEq` passes `allow list`.
    const prefix = `${cleanCol}/`;
    for (const [docPath, docData] of beforeDocs.entries()) {
      if (!docPath.startsWith(prefix)) continue;
      const rest = docPath.slice(prefix.length);
      if (rest.includes('/')) continue;
      const matchesFilter = Object.entries(whereEq).every(([k, v]) =>
        rulesEqual(docData[k], v)
      );
      if (!matchesFilter) continue;
      const allowedDoc = this.evaluateCandidates(docPath, 'list', {
        auth,
        requestData: null,
        existingData: docData,
        beforeDocs,
        afterDocs: beforeDocs,
        nowMs,
      });
      if (!allowedDoc) return false;
    }

    return true;
  }

  canCreate(
    beforeDocs: Map<string, Record<string, unknown>>,
    path: string,
    data: Record<string, unknown>,
    auth: SimAuth | null,
    batchWrites: BatchWriteSpec[] = [],
    nowMs = 1700000000000
  ): boolean {
    const cleanPath = path.replace(/^\/+/, '');
    if (beforeDocs.has(cleanPath)) return false;
    const afterDocs = buildAfterDocs(beforeDocs, [
      ...batchWrites,
      { op: 'create', path: cleanPath, data },
    ]);
    return this.evaluateCandidates(cleanPath, 'create', {
      auth,
      requestData: data,
      existingData: null,
      beforeDocs,
      afterDocs,
      nowMs,
    });
  }

  canUpdate(
    beforeDocs: Map<string, Record<string, unknown>>,
    path: string,
    newData: Record<string, unknown>,
    auth: SimAuth | null,
    batchWrites: BatchWriteSpec[] = [],
    nowMs = 1700000000000
  ): boolean {
    const cleanPath = path.replace(/^\/+/, '');
    const existingData = beforeDocs.get(cleanPath) ?? null;
    if (!existingData) return false;
    const afterDocs = buildAfterDocs(beforeDocs, [
      ...batchWrites,
      { op: 'update', path: cleanPath, data: newData },
    ]);
    return this.evaluateCandidates(cleanPath, 'update', {
      auth,
      requestData: newData,
      existingData,
      beforeDocs,
      afterDocs,
      nowMs,
    });
  }

  canDelete(
    beforeDocs: Map<string, Record<string, unknown>>,
    path: string,
    auth: SimAuth | null,
    batchWrites: BatchWriteSpec[] = [],
    nowMs = 1700000000000
  ): boolean {
    const cleanPath = path.replace(/^\/+/, '');
    const existingData = beforeDocs.get(cleanPath) ?? null;
    if (!existingData) return false;
    const afterDocs = buildAfterDocs(beforeDocs, [
      ...batchWrites,
      { op: 'delete', path: cleanPath },
    ]);
    return this.evaluateCandidates(cleanPath, 'delete', {
      auth,
      requestData: null,
      existingData,
      beforeDocs,
      afterDocs,
      nowMs,
    });
  }
}

export function buildAfterDocs(
  beforeDocs: Map<string, Record<string, unknown>>,
  writes: BatchWriteSpec[]
): Map<string, Record<string, unknown>> {
  const after = new Map<string, Record<string, unknown>>();
  for (const [k, v] of beforeDocs.entries()) {
    after.set(k, v);
  }
  for (const w of writes) {
    const p = w.path.replace(/^\/+/, '');
    if (w.op === 'delete') {
      after.delete(p);
    } else if (w.data) {
      after.set(p, w.data);
    }
  }
  return after;
}
