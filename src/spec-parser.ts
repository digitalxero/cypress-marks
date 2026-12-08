import { parse, type ParserPlugin } from '@babel/parser';

export interface TestInfo {
  name: string;
  tags: string[];
  suiteNames: string[];
  suiteTags: string[];
  /** The test's name, or a parent suite's, is only known at run time: name filters can't rule it out. */
  nameUnknown?: boolean;
}

/**
 * What a spec registers. When `known` is false the spec must be included and
 * left to the browser-side filter; `reason` says why it could not be read.
 */
export type SpecMetadata =
  | { known: true; tests: TestInfo[] }
  | { known: false; reason: string };

/** A syntax tree node. Only `type` is relied on; every other field is checked before use. */
interface AstNode {
  type: string;
  [key: string]: unknown;
}

interface Suite {
  name: string;
  tags: string[];
  nameUnknown: boolean;
}

interface Scope {
  suites: Suite[];
  /** False inside a function that is defined here but called somewhere else. */
  inPlace: boolean;
}

const SUITE_KEYWORDS = new Set(['describe', 'context']);
const TEST_KEYWORDS = new Set(['it', 'specify']);
const GLOBAL_OBJECTS = new Set(['globalThis', 'window', 'self']);
// Calls that run their callback immediately, once per item, in the current suite.
const IN_PLACE_CALLERS = new Set(['forEach', 'map', 'flatMap', 'each', 'times']);
// Hooks run with the tests, and x-prefixed calls only make pending tests: neither registers a test that runs.
const NON_REGISTERING_CALLS = new Set([
  'before', 'beforeEach', 'after', 'afterEach', 'xit', 'xspecify', 'xdescribe', 'xcontext',
]);
// Globals whose calls never register tests, such as `Cypress.on(...)` or `require('./commands')`.
const SAFE_ROOTS = new Set([
  // `this` in a suite callback is the suite itself: `this.timeout(5000)`, `this.retries(2)`.
  'this', 'Cypress', 'cy', 'console', 'require', 'expect', 'assert', 'chai',
  'Object', 'Array', 'JSON', 'Math', 'Number', 'String', 'Boolean', 'Date', 'Symbol', 'Reflect',
]);
const FUNCTION_TYPES = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
  'ObjectMethod',
  'ClassMethod',
  'ClassPrivateMethod',
]);
// `x as T`, `x satisfies T`, `x!`, `<T>x`, Flow's `(x: T)`, `(x)`
const WRAPPER_TYPES = new Set([
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSNonNullExpression',
  'TSTypeAssertion',
  'TypeCastExpression',
  'ParenthesizedExpression',
]);
// Position and comment fields: never part of the program.
const SKIPPED_KEYS = new Set([
  'loc',
  'start',
  'end',
  'range',
  'extra',
  'leadingComments',
  'trailingComments',
  'innerComments',
]);

function isNode(value: unknown): value is AstNode {
  return typeof value === 'object' && value !== null && typeof (value as AstNode).type === 'string';
}

function isFunctionNode(node: AstNode): boolean {
  return FUNCTION_TYPES.has(node.type);
}

/** Narrows an optional argument to a function written inline. */
function isFunction(node: AstNode | undefined): node is AstNode {
  return node !== undefined && isFunctionNode(node);
}

function unwrap(node: AstNode): AstNode {
  let current = node;
  while (WRAPPER_TYPES.has(current.type) && isNode(current.expression)) {
    current = current.expression;
  }
  return current;
}

/** The text of a string literal or of a template without `${}`; undefined for anything else. */
function staticString(node: AstNode): string | undefined {
  if (node.type === 'StringLiteral') return node.value as string;
  if (node.type === 'TemplateLiteral' && (node.expressions as unknown[]).length === 0) {
    const [quasi] = node.quasis as { value: { cooked?: string | null } }[];
    return quasi.value.cooked ?? undefined;
  }
  return undefined;
}

/** `name` for `name`, `obj.name`, and `obj?.name`; undefined for computed access. */
function memberName(node: AstNode): string | undefined {
  if (node.type !== 'MemberExpression' && node.type !== 'OptionalMemberExpression') return undefined;
  if (node.computed || !isNode(node.property) || node.property.type !== 'Identifier') return undefined;
  return node.property.name as string;
}

/**
 * The describe/context/it/specify a callee refers to: called directly, on
 * globalThis/window, and with `.skip` or `.only`.
 */
function keywordOf(callee: AstNode): { keyword: string; modifier?: string } | undefined {
  let target = callee;
  let modifier: string | undefined;
  const last = memberName(target);
  if ((last === 'skip' || last === 'only') && isNode(target.object)) {
    modifier = last;
    target = target.object;
  }
  const keyword = globalFunctionName(target);
  if (keyword === undefined || !(SUITE_KEYWORDS.has(keyword) || TEST_KEYWORDS.has(keyword))) {
    return undefined;
  }
  return { keyword, modifier };
}

/** The function name a callee ends in: `fn` for `fn` and for `obj.fn`. */
function calleeName(callee: AstNode): string | undefined {
  return callee.type === 'Identifier' ? (callee.name as string) : memberName(callee);
}

/** The name of a global function called directly or on globalThis/window; undefined for methods. */
function globalFunctionName(callee: AstNode): string | undefined {
  if (callee.type === 'Identifier') return callee.name as string;
  const object = callee.object;
  if (isNode(object) && object.type === 'Identifier' && GLOBAL_OBJECTS.has(object.name as string)) {
    return memberName(callee);
  }
  return undefined;
}

/** The identifier a call chain starts from: `cy` for `cy.get(x).then(y)`. */
function rootName(callee: AstNode): string | undefined {
  let current = unwrap(callee);
  while (true) {
    if (current.type === 'Identifier') return current.name as string;
    if (current.type === 'ThisExpression') return 'this';
    const next =
      current.type === 'MemberExpression' || current.type === 'OptionalMemberExpression'
        ? current.object
        : current.type === 'CallExpression' || current.type === 'OptionalCallExpression'
          ? current.callee
          : undefined;
    if (!isNode(next)) return undefined;
    current = unwrap(next);
  }
}

/** The call an expression statement makes for its side effects, through `await` and `void`. */
function statementCall(statement: AstNode): AstNode | undefined {
  let expression = statement.expression;
  while (isNode(expression)) {
    const current = unwrap(expression);
    if (current.type === 'CallExpression' || current.type === 'OptionalCallExpression') return current;
    if (current.type !== 'AwaitExpression' && current.type !== 'UnaryExpression') return undefined;
    expression = current.argument;
  }
  return undefined;
}

function pluginsFor(fileName: string): ParserPlugin[][] {
  if (/\.tsx$/i.test(fileName)) return [['typescript', 'jsx', 'decorators-legacy']];
  if (/\.[cm]?ts$/i.test(fileName)) return [['typescript', 'decorators-legacy']];
  // Plain JavaScript first; Flow annotations only when that fails.
  return [
    ['jsx', 'decorators-legacy'],
    ['jsx', 'flow', 'decorators-legacy'],
  ];
}

function parseProgram(source: string, fileName: string): AstNode {
  let failure: unknown;
  for (const plugins of pluginsFor(fileName)) {
    try {
      const file = parse(source, {
        sourceType: 'unambiguous',
        allowReturnOutsideFunction: true,
        allowAwaitOutsideFunction: true,
        allowImportExportEverywhere: true,
        allowSuperOutsideMethod: true,
        allowUndeclaredExports: true,
        errorRecovery: false,
        plugins,
      });
      return file.program as unknown as AstNode;
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}

/**
 * Read the tests a spec registers, with the suite names and tags each one
 * inherits, without running it.
 *
 * The result must never hide a test that would run. Whenever the source does
 * not say for certain what is registered, the spec is reported as not known
 * and the caller includes it:
 * - the file does not parse;
 * - `tags` is not a literal list of `@` strings, or the config is not an object literal;
 * - a suite's callback is not written inline;
 * - a test or suite is registered inside a function that is defined here and
 *   called somewhere else (a shared helper), or handed to a call that is not a
 *   plain loop;
 * - where tests are registered, a statement calls a function that is not a hook
 *   or a plain loop (`sharedTests();`), since it may register tests of its own;
 * - `.only` is used, or arguments are spread.
 */
export function parseSpec(source: string, fileName: string): SpecMetadata {
  let program: AstNode;
  try {
    program = parseProgram(source, fileName);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { known: false, reason: `syntax not understood: ${message}` };
  }

  const tests: TestInfo[] = [];
  let reason: string | undefined;
  const giveUp = (why: string): void => {
    reason ??= why;
  };

  /** Tags from a config argument; gives up when they cannot be read from the source. */
  const tagsOf = (configArg: AstNode): string[] => {
    const config = unwrap(configArg);
    if (config.type !== 'ObjectExpression') {
      giveUp('a test or suite config is not an object literal');
      return [];
    }
    let list: AstNode | undefined;
    for (const property of config.properties as AstNode[]) {
      if (property.type !== 'ObjectProperty' && property.type !== 'ObjectMethod') {
        giveUp('a test or suite config uses a spread');
        return [];
      }
      const key = property.key as AstNode;
      if (property.computed) {
        const computedName = staticString(unwrap(key));
        if (computedName === undefined && key.type !== 'NumericLiteral') {
          // A key worked out at run time may be `tags`.
          giveUp('a test or suite config has a computed key');
          return [];
        }
        if (computedName !== 'tags') continue;
      } else if ((key.type === 'Identifier' ? key.name : staticString(key)) !== 'tags') {
        continue;
      }
      if (property.type === 'ObjectMethod') {
        giveUp('tags is a getter or a method');
        return [];
      }
      list = unwrap(property.value as AstNode); // the last `tags` wins, as at run time
    }
    if (list === undefined) return [];
    if (list.type !== 'ArrayExpression') {
      giveUp('tags is not a literal list');
      return [];
    }
    const tags: string[] = [];
    for (const element of list.elements as (AstNode | null)[]) {
      const tag = element ? staticString(unwrap(element)) : undefined;
      // The browser rejects a tag without "@"; include the spec so that error is seen.
      if (tag === undefined || !tag.startsWith('@')) {
        giveUp('tags is not a literal list of @ strings');
        return [];
      }
      tags.push(tag);
    }
    return tags;
  };

  const visitChildren = (node: AstNode, scope: Scope): void => {
    for (const key in node) {
      if (SKIPPED_KEYS.has(key)) continue;
      const value = node[key];
      if (Array.isArray(value)) {
        for (const item of value) if (isNode(item)) visit(item, scope);
      } else if (isNode(value)) {
        visit(value, scope);
      }
    }
  };

  const visitRegistration = (
    node: AstNode,
    keyword: string,
    modifier: string | undefined,
    scope: Scope
  ): void => {
    const args = node.arguments as AstNode[];
    if (args.length === 0) return;
    if (!scope.inPlace) {
      giveUp(`${keyword}() is called inside a function that runs somewhere else`);
    }
    if (args.some(arg => arg.type === 'SpreadElement')) {
      giveUp(`${keyword}() is called with spread arguments`);
      for (const arg of args) visit(arg, scope);
      return;
    }
    // `.only` bypasses the browser-side filter, so its tests run whatever the filters say.
    if (modifier === 'only') giveUp(`${keyword}.only is used`);

    const [nameArg, secondArg, thirdArg] = args;
    const literalName = staticString(unwrap(nameArg));
    const name = literalName ?? source.slice(nameArg.start as number, nameArg.end as number);
    const nameUnknown = literalName === undefined;

    // As at run time: a function in second place is the callback; otherwise the
    // second argument is the config and the third is the callback.
    const second = secondArg && unwrap(secondArg);
    let configArg: AstNode | undefined;
    let callback: AstNode | undefined;
    if (isFunction(second)) {
      callback = second;
    } else if (thirdArg) {
      configArg = secondArg;
      callback = unwrap(thirdArg);
    }
    const tags = configArg ? tagsOf(configArg) : [];

    // The name and config are evaluated before the suite is entered.
    visit(nameArg, scope);
    if (configArg) visit(configArg, scope);
    for (const extra of args.slice(callback === second ? 2 : 3)) visit(extra, scope);

    if (SUITE_KEYWORDS.has(keyword)) {
      if (!isFunction(callback)) {
        // `describe('S', sharedTests)`, `describe('S', wrap(fn))`, `describe('S', a ? b : c)`
        giveUp(`the callback of ${keyword}() is not written inline`);
        if (callback) visit(callback, scope);
        else if (secondArg) visit(secondArg, scope);
        return;
      }
      const suites = [...scope.suites, { name, tags, nameUnknown }];
      visitChildren(callback, { suites, inPlace: scope.inPlace });
      return;
    }

    // Two arguments where the second is a config alone: a pending test, which never runs.
    const pending = !callback && (!second || second.type === 'ObjectExpression');
    if (!pending) {
      const test: TestInfo = {
        name,
        tags,
        suiteNames: scope.suites.map(suite => suite.name),
        suiteTags: scope.suites.flatMap(suite => suite.tags),
      };
      if (nameUnknown || scope.suites.some(suite => suite.nameUnknown)) test.nameUnknown = true;
      tests.push(test);
    }
    // A test's body runs later and registers nothing; only a callback expression is evaluated here.
    if (callback && !isFunction(callback)) visit(callback, scope);
    else if (!callback && secondArg) visit(secondArg, scope);
  };

  const visitCall = (node: AstNode, scope: Scope, isStatement: boolean): void => {
    const callee = node.callee as AstNode;
    const args = node.arguments as AstNode[];
    const registration = keywordOf(callee);
    if (registration) {
      visitRegistration(node, registration.keyword, registration.modifier, scope);
      return;
    }
    const target = unwrap(callee);
    const globalName = globalFunctionName(target);
    if (globalName !== undefined && NON_REGISTERING_CALLS.has(globalName)) return;
    const name = calleeName(target);

    // `(() => { ... })()` runs right here.
    const immediate = isFunctionNode(target);
    if (immediate) visitChildren(target, scope);
    else visit(callee, scope);

    const loop = name !== undefined && IN_PLACE_CALLERS.has(name);
    let followed = immediate;
    for (const arg of args) {
      const value = unwrap(arg);
      if (loop && isFunctionNode(value)) {
        followed = true;
        visitChildren(value, scope);
      } else {
        visit(arg, scope);
      }
    }

    // Where tests are registered, a call made for its side effects may register tests itself.
    if (isStatement && scope.inPlace && !followed) {
      const root = rootName(target);
      if (root === undefined || !SAFE_ROOTS.has(root)) {
        const text = source.slice(callee.start as number, callee.end as number);
        giveUp(`${text}() is called where tests are registered and may register its own`);
      }
    }
  };

  const visit = (node: AstNode, scope: Scope): void => {
    if (isFunctionNode(node)) {
      // Defined here, called later from who knows where.
      visitChildren(node, { suites: scope.suites, inPlace: false });
      return;
    }
    if (node.type === 'CallExpression' || node.type === 'OptionalCallExpression') {
      visitCall(node, scope, false);
      return;
    }
    if (node.type === 'ExpressionStatement') {
      const call = statementCall(node);
      if (call) {
        visitCall(call, scope, true);
        return;
      }
    }
    visitChildren(node, scope);
  };

  visit(program, { suites: [], inPlace: true });
  return reason === undefined ? { known: true, tests } : { known: false, reason };
}
