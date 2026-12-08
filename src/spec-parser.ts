export interface TestInfo {
  name: string;
  tags: string[];
  suiteNames: string[];
  suiteTags: string[];
  /** The test's or a suite's name is a template with ${...}: name filters can't rule it out. */
  nameUnknown?: boolean;
}

// A "/" after one of these starts a regex; after anything else it is division.
const REGEX_PRECEDERS = '(,=:[!&|?{};+-*%>~^';
const REGEX_KEYWORDS = new Set([
  'return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do',
  'else', 'yield', 'await',
]);

/**
 * Blank out comments and the contents of string, template and regex literals (same length, so
 * indexes line up with the source) so parentheses and test calls inside them are ignored.
 * Literal delimiters are kept, so a later "/" reads as division.
 *
 * Quoted strings and regexes must close on the line they open on; otherwise the opening
 * character is treated as code. This keeps an apostrophe in JSX text, or a "/" read as a regex
 * by mistake, from masking the rest of the file.
 *
 * onUncertain is called when a "/" can't be read cheaply as a regex or division.
 */
export function maskNonCode(source: string, onUncertain?: () => void): string {
  const n = source.length;
  const out = source.split('');
  const blank = (from: number, to: number): void => {
    for (let k = from; k < to; k++) if (out[k] !== '\n') out[k] = ' ';
  };
  // Closing "/" of each regex literal: a "/" after one is division, after any other "/" a regex.
  const regexEnds = new Set<number>();

  // Looks back through the already-masked output, so comments before the "/" are skipped.
  const isRegexStart = (i: number): boolean => {
    let j = i - 1;
    while (j >= 0 && /\s/.test(out[j])) j--;
    if (j < 0) return true;
    if (/[\w$]/.test(out[j])) {
      let k = j;
      while (k >= 0 && /[\w$]/.test(out[k])) k--;
      // A property name (`o.in`) is an operand, not a keyword.
      return out[k] !== '.' && REGEX_KEYWORDS.has(out.slice(k + 1, j + 1).join(''));
    }
    // After `)`: a regex only when the parentheses are an `if (...)`/`while (...)`-style condition.
    if (out[j] === ')') {
      let depth = 0;
      let k = j;
      for (; k >= 0; k--) {
        if (out[k] === ')') depth++;
        else if (out[k] === '(' && --depth === 0) break;
      }
      k--;
      while (k >= 0 && /\s/.test(out[k])) k--;
      let end = k + 1;
      while (k >= 0 && /[\w$]/.test(out[k])) k--;
      let word = out.slice(k + 1, end).join('');
      // `for await (...)`: the keyword before `await` decides.
      if (word === 'await') {
        while (k >= 0 && /\s/.test(out[k])) k--;
        end = k + 1;
        while (k >= 0 && /[\w$]/.test(out[k])) k--;
        word = out.slice(k + 1, end).join('');
      }
      while (k >= 0 && /\s/.test(out[k])) k--;
      return out[k] !== '.' && ['if', 'while', 'for', 'with'].includes(word);
    }
    // A division operator needs an operand next, so `a / /re/` starts a regex.
    if (out[j] === '/') return !regexEnds.has(j);
    // `++`/`--`: postfix after an operand (then "/" is division), else prefix (then a regex).
    if ((out[j] === '+' || out[j] === '-') && out[j - 1] === out[j]) {
      let k = j - 2;
      while (k >= 0 && (out[k] === ' ' || out[k] === '\t')) k--;
      // Postfix can't follow a line break, so `++` at a line start is prefix.
      if (k < 0 || out[k] === '\n' || out[k] === '\r') return true;
      if (/[\w$]/.test(out[k])) {
        let s = k;
        while (s >= 0 && /[\w$]/.test(out[s])) s--;
        const word = out.slice(s + 1, k + 1).join('');
        return out[s] !== '.' && REGEX_KEYWORDS.has(word);
      }
      if (out[k] === ']') return false;
      // `(x)++` vs `if (c) ++`: too costly to tell apart, so the caller keeps the spec.
      if (out[k] === ')') onUncertain?.();
      return out[k] !== ')';
    }
    // `</div>`/`</>` is a JSX closing tag; any other "/" after `<` could be a regex, so keep the spec.
    if (out[j] === '<') {
      const jsxClose = j === i - 1 && /^\/(?:[A-Za-z_$][\w$.:-]*\s*)?>/.test(source.slice(i, i + 200));
      if (!jsxClose) onUncertain?.();
      return false;
    }
    // TypeScript's non-null `x!` / `f()!` is an operand, so a "/" after it is division.
    if (out[j] === '!' && j > 0 && /[\w$)\]]/.test(out[j - 1])) return false;
    return REGEX_PRECEDERS.includes(out[j]);
  };

  const skipQuoted = (i: number): number => {
    let j = i + 1;
    while (j < n && source[j] !== source[i]) {
      if (source[j] === '\n') return i;
      // A backslash before CRLF continues the string onto the next line.
      if (source[j] === '\\' && source[j + 1] === '\r' && source[j + 2] === '\n') j += 3;
      else j += source[j] === '\\' ? 2 : 1;
    }
    if (j >= n) return i;
    blank(i + 1, j);
    return j + 1;
  };

  const skipRegex = (i: number): number => {
    let j = i + 1;
    let inClass = false;
    while (j < n && (inClass || source[j] !== '/')) {
      if (source[j] === '\n') return i;
      if (source[j] === '\\') j++;
      else if (source[j] === '[') inClass = true;
      else if (source[j] === ']') inClass = false;
      j++;
    }
    if (j >= n) return i;
    blank(i + 1, j);
    regexEnds.add(j);
    return j + 1;
  };

  // Template literal: text and "$" are blanked; {...} is scanned as code, so nested literals are masked.
  const skipTemplate = (i: number): number => {
    let j = i + 1;
    let textStart = j;
    while (j < n) {
      if (source[j] === '\\') {
        j += 2;
      } else if (source[j] === '`') {
        blank(textStart, j);
        return j + 1;
      } else if (source[j] === '$' && source[j + 1] === '{') {
        blank(textStart, j + 1);
        j = scanCode(j + 2, true);
        textStart = j;
      } else {
        j++;
      }
    }
    blank(textStart, n);
    return n;
  };

  // End of the comment or literal starting at i, or i if code starts there.
  const skipNonCode = (i: number): number => {
    const c = source[i];
    if (c === '/' && source[i + 1] === '/') {
      const end = source.indexOf('\n', i);
      const stop = end < 0 ? n : end;
      blank(i, stop);
      return stop;
    }
    if (c === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      const stop = end < 0 ? n : end + 2;
      blank(i, stop);
      return stop;
    }
    if (c === '/' && isRegexStart(i)) return skipRegex(i);
    if (c === "'" || c === '"') return skipQuoted(i);
    if (c === '`') return skipTemplate(i);
    return i;
  };

  // Scans code from i; inside ${...}, stops after the closing brace.
  const scanCode = (i: number, inInterpolation: boolean): number => {
    let depth = 0;
    let j = i;
    while (j < n) {
      const end = skipNonCode(j);
      if (end > j) {
        j = end;
        continue;
      }
      if (inInterpolation && source[j] === '{') depth++;
      else if (inInterpolation && source[j] === '}') {
        if (depth === 0) return j + 1;
        depth--;
      }
      j++;
    }
    return n;
  };

  scanCode(0, false);
  return out.join('');
}

/**
 * Whether every bracket in masked code closes in order. When masking misreads a literal (a regex
 * read as division, JSX text), a stray bracket can move a suite's end, so the spec is kept instead.
 */
function bracketsBalance(code: string): boolean {
  const stack: string[] = [];
  for (const c of code) {
    if (c === '{' || c === '(' || c === '[') stack.push(c);
    else if (c === '}' || c === ')' || c === ']') {
      if (stack.pop() !== { '}': '{', ')': '(', ']': '[' }[c]) return false;
    }
  }
  return stack.length === 0;
}

/** Index of the bracket closing the one at `open` in masked code, or the end of the code. */
function closingBracket(code: string, open: number): number {
  const [opener, closer] = code[open] === '{' ? ['{', '}'] : ['(', ')'];
  let depth = 0;
  for (let j = open; j < code.length; j++) {
    if (code[j] === opener) depth++;
    else if (code[j] === closer && --depth === 0) return j;
  }
  return code.length;
}

// Starts of functions that can be called later from anywhere (type parameters and one level of
// parentheses in parameters allowed): a named `function f(`, `f = (...) =>` or `f: (...) =>`,
// `f = function` or `f: function` (either may be wrapped in parentheses), or an object/class
// method `f(...) {`. A named function passed straight to a call
// (`describe('S', function suite() {...})`) is excluded by the caller.
const HELPER_HEAD =
  /\bfunction\b\s*\*?\s*[\w$]+\s*(?:<[^()]*?>\s*)?\(|[\w$\]]\s*[=:](?!=)\s*\(?\s*(?:async\s*)?(?:function\b|(?:<[^()]*?>\s*)?(?:\((?:[^()]|\([^()]*\))*\)|[\w$]+)(?:\s*:\s*[\w$<>[\]., |]+)?\s*=>)|[{,;]\s*(?:async\s+)?(?!(?:if|for|while|switch|catch|with|function)\b)[\w$]+\s*(?:<[^()]*?>\s*)?\((?:[^()]|\([^()]*\))*\)(?:\s*:\s*[\w$<>[\]., |]+)?\s*\{/g;

/**
 * Body ranges of helper functions in masked code: functions that aren't passed straight to a call,
 * so they may run inside any suite and the tests they register have an unknown scope.
 */
function helperBodies(code: string): [number, number][] {
  const ranges: [number, number][] = [];
  for (const m of code.matchAll(HELPER_HEAD)) {
    const at = m.index ?? 0;
    if (m[0].startsWith('function')) {
      let k = at - 1;
      while (k >= 0 && /\s/.test(code[k])) k--;
      if (code[k] === '(' || code[k] === ',') continue;
    }
    const end = at + m[0].length;
    if (m[0].endsWith('{')) {
      ranges.push([end - 1, closingBracket(code, end - 1)]);
    } else if (m[0].endsWith('=>')) {
      let k = end;
      while (k < code.length && /\s/.test(code[k])) k++;
      if (code[k] === '{') {
        ranges.push([k, closingBracket(code, k)]);
      } else {
        // A concise body runs to the first `,`, `;` or closer outside brackets, or a blank line.
        let depth = 0;
        let j = k;
        for (; j < code.length; j++) {
          const c = code[j];
          if ('([{'.includes(c)) depth++;
          else if (')]}'.includes(c) && --depth < 0) break;
          else if (depth === 0 && (c === ',' || c === ';')) break;
        }
        ranges.push([k, j]);
      }
    } else {
      // `function name(...)` / `= function (...)`: the body follows the parameter list.
      const paren = code.indexOf('(', m[0].startsWith('function') ? at : at + m[0].length - 1);
      const body = code.indexOf('{', closingBracket(code, paren));
      if (body >= 0) ranges.push([body, closingBracket(code, body)]);
    }
  }
  return ranges;
}

// The callback head up to its body: `() =>`, `async (done) =>`, `x =>`, `function name(...)`.
const CALLBACK_HEAD = /^\s*(?:async\s*)?(?:(?:\([^()]*\)|[\w$]+)\s*=>|function\b[^(]*\([^()]*\))\s*/;

/**
 * Where a describe(...) matched at `start` (config ending at `configEnd`) ends: the callback's
 * block when it has one, since braces in JSX text are always balanced (unlike parentheses), or
 * else the call's closing parenthesis (`() => [it(...), ...]`).
 */
function suiteEnd(code: string, start: number, configEnd: number): number {
  const head = CALLBACK_HEAD.exec(code.slice(configEnd));
  if (head && code[configEnd + head[0].length] === '{') {
    return closingBracket(code, configEnd + head[0].length);
  }
  return closingBracket(code, code.indexOf('(', start));
}

/**
 * Extract tags from a Cypress config object string like { tags: ['@smoke', '@fast'] }
 */
export function extractTagsFromConfig(configStr: string): string[] {
  // Match tags: ['@tag1', '@tag2'] or tags: ["@tag1", "@tag2"]
  const tagsMatch = configStr.match(/tags\s*:\s*\[\s*([^\]]*)\s*\]/);
  if (!tagsMatch) return [];

  const tagsContent = tagsMatch[1];
  const tags: string[] = [];

  // Match individual tag strings
  const tagMatches = tagsContent.matchAll(/['"](@[^'"]+)['"]/g);
  for (const match of tagMatches) {
    tags.push(match[1]);
  }

  return tags;
}

/**
 * Parse a Cypress spec file and extract test information including tags.
 * This handles the Cypress-specific { tags: [] } config syntax.
 *
 * Returns null when a suite's callback is defined elsewhere, since its tests can't be scoped;
 * the spec is then included and filtered in the browser.
 */
export function parseSpecFile(source: string): TestInfo[] | null {
  const tests: TestInfo[] = [];
  // Each suite lasts until suiteEnd().
  const suiteStack: { name: string; tags: string[]; end: number }[] = [];

  // Regex to match describe/context/it/specify calls with optional config
  // Handles: describe('name', { tags: [...] }, () => {})
  //          describe('name', () => {})
  //          it('name', { tags: [...] }, () => {})
  const testPattern = /\b(describe|context|it|specify)(?:\.skip|\.only)?\s*\(\s*(['"`])(.+?)\2\s*(?:,\s*(\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}))?\s*,/g;

  // Scopes are found on the masked copy; names and configs are read from the source.
  let uncertain = false;
  const code = maskNonCode(source, () => {
    uncertain = true;
  });
  if (uncertain || !bracketsBalance(code)) return null;

  const helpers = helperBodies(code);

  // Bracket depth of the masked code, advanced as matches move forward.
  let depth = 0;
  let depthPos = 0;
  const depthAt = (pos: number): number => {
    for (; depthPos < pos; depthPos++) {
      if ('{(['.includes(code[depthPos])) depth++;
      else if ('})]'.includes(code[depthPos])) depth--;
    }
    return depth;
  };

  let match;
  while ((match = testPattern.exec(source)) !== null) {
    const [, keyword, , name, configStr] = match;
    const matchStart = match.index;

    // A call inside a comment or literal: skip it, and retry just after its start so a real
    // call it overlapped is still found.
    if (code[matchStart] !== source[matchStart]) {
      testPattern.lastIndex = matchStart + 1;
      continue;
    }

    while (suiteStack.length > 0 && suiteStack[suiteStack.length - 1].end < matchStart) {
      suiteStack.pop();
    }

    // A call in a helper's body runs wherever the helper is called, so its suite is unknown.
    if (helpers.some(([from, to]) => matchStart > from && matchStart < to)) return null;

    // Outside every suite, a call nested in a function, block or argument list may be run from
    // inside a suite (`function cases() { it(...) }`), so its scope can't be known.
    if (
      suiteStack.length === 0 &&
      (depthAt(matchStart) > 0 || /=>\s*$/.test(code.slice(Math.max(0, matchStart - 100), matchStart)))
    ) {
      return null;
    }

    const tags = configStr ? extractTagsFromConfig(configStr) : [];

    if (keyword === 'describe' || keyword === 'context') {
      const configEnd = matchStart + match[0].length;
      const end = suiteEnd(code, matchStart, configEnd);
      if (end >= code.length) return null;
      // A callback defined elsewhere (`describe('S', suiteTests)`): its tests can't be scoped.
      if (!/=>|\bfunction\b/.test(code.slice(configEnd, end))) return null;
      suiteStack.push({ name, tags, end });
    } else if (keyword === 'it' || keyword === 'specify') {
      tests.push({
        name,
        tags,
        suiteNames: suiteStack.map(s => s.name),
        suiteTags: suiteStack.flatMap(s => s.tags),
      });
    }
  }

  return tests;
}

type TypeScript = typeof import('typescript');
type TsNode = import('typescript').Node;
type TsExpression = import('typescript').Expression;

const TEST_KEYWORDS = ['describe', 'context', 'it', 'specify'];
const GLOBAL_OBJECTS = ['globalThis', 'window'];

/** Whether `ts` has the compiler API this parser uses (any version with it will do). */
export function isUsableTypeScript(ts: unknown): ts is TypeScript {
  const api = ts as Partial<TypeScript> | null;
  return (
    typeof api?.createSourceFile === 'function' &&
    typeof api.forEachChild === 'function' &&
    api.ScriptKind?.TSX !== undefined
  );
}

/** TypeScript recovered from syntax it can't read; the scanner may misread it too, so keep the spec. */
class ParseDiagnosticsError extends Error {}

/**
 * Parse a spec with the TypeScript compiler. Same contract as parseSpecFile: describe/context/
 * it/specify (and .skip/.only) called with a literal name and a callback or config, and `tags`
 * from a literal config object. Template names with ${...} are kept as source text and flagged
 * nameUnknown. Returns null when a test or suite has any other computed name, or non-literal tags,
 * since what it registers can't be known; the spec is then included and filtered in the browser.
 */
export function parseSpecFileWithTypeScript(
  ts: TypeScript,
  source: string,
  fileName: string
): TestInfo[] | null {
  const kind = /\.tsx$/i.test(fileName)
    ? ts.ScriptKind.TSX
    : /\.jsx$/i.test(fileName)
      ? ts.ScriptKind.JSX
      : /\.[cm]?ts$/i.test(fileName)
        ? ts.ScriptKind.TS
        : ts.ScriptKind.JS;
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, false, kind);
  // An error-recovered tree (syntax newer than this TypeScript) can't be trusted.
  const diagnostics = (file as { parseDiagnostics?: unknown[] }).parseDiagnostics?.length ?? 0;
  if (diagnostics > 0) {
    throw new ParseDiagnosticsError(`TypeScript ${ts.version} reported ${diagnostics} parse error(s)`);
  }
  const tests: TestInfo[] = [];
  let unknown = false;

  // Guards that only some TypeScript versions have (names changed across 4.x and 5.x).
  const optionalGuards = ['isTypeAssertionExpression', 'isTypeAssertion', 'isSatisfiesExpression']
    .map(name => (ts as unknown as Record<string, unknown>)[name])
    .filter((guard): guard is (node: TsNode) => boolean => typeof guard === 'function');

  // `x as T`, `x satisfies T`, `<T>x`, `(x)`, `x!`
  const unwrap = (node: TsExpression): TsExpression => {
    while (
      ts.isAsExpression(node) ||
      ts.isParenthesizedExpression(node) ||
      ts.isNonNullExpression(node) ||
      optionalGuards.some(guard => guard(node))
    ) {
      node = (node as unknown as { expression: TsExpression }).expression;
    }
    return node;
  };

  // A property's name when it is known statically: `tags`, `'tags'`, `['tags']`, `[\`tags\`]`.
  const staticName = (name: TsNode): string | undefined => {
    if (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)) {
      return name.text;
    }
    if (ts.isComputedPropertyName(name)) {
      const key = unwrap(name.expression);
      if (ts.isStringLiteralLike(key) || ts.isNumericLiteral(key)) return key.text;
    }
    return undefined;
  };

  /**
   * Tags from the config argument. Anything that could supply tags the parser can't read makes
   * the spec unknown: a non-literal config, a spread, `{ tags }`, a `tags` getter/setter/method,
   * a dynamic computed key, or a `tags` value that isn't a literal list.
   */
  const tagsOf = (arg: TsExpression | undefined, isConfig: boolean): string[] => {
    const config = arg && unwrap(arg);
    if (!config) return [];
    if (!ts.isObjectLiteralExpression(config)) {
      if (isConfig) unknown = true;
      return [];
    }
    let list: TsExpression | undefined;
    for (const p of config.properties) {
      if (ts.isSpreadAssignment(p)) {
        unknown = true;
        return [];
      }
      const name = p.name && staticName(p.name);
      if (name === undefined && p.name) {
        // A dynamic computed key may be `tags`.
        unknown = true;
        return [];
      }
      if (name !== 'tags') continue;
      if (!ts.isPropertyAssignment(p)) {
        // `{ tags }`, `get tags()`, `set tags(v)`, `tags() {}`
        unknown = true;
        return [];
      }
      list = unwrap(p.initializer); // the last `tags` wins, as at runtime
    }
    if (!list) return [];
    const elements = ts.isArrayLiteralExpression(list) ? list.elements.map(unwrap) : [];
    if (!ts.isArrayLiteralExpression(list) || !elements.every(ts.isStringLiteralLike)) {
      unknown = true;
      return [];
    }
    return elements.map(e => e.text).filter(tag => tag.startsWith('@'));
  };

  /** describe/it/... called as `name`, `name.skip`/`.only`, or on globalThis/window. */
  const keywordOf = (callee: TsExpression): string => {
    if (ts.isPropertyAccessExpression(callee) && ['skip', 'only'].includes(callee.name.text)) {
      callee = callee.expression;
    }
    if (ts.isIdentifier(callee)) return callee.text;
    if (
      ts.isPropertyAccessExpression(callee) &&
      ts.isIdentifier(callee.expression) &&
      GLOBAL_OBJECTS.includes(callee.expression.text)
    ) {
      return callee.name.text;
    }
    // `bdd.describe(...)` may be an alias of a test keyword: its registrations can't be known.
    if (ts.isPropertyAccessExpression(callee) && TEST_KEYWORDS.includes(callee.name.text)) {
      unknown = true;
    }
    return '';
  };

  /**
   * `detached`: inside a function that isn't passed straight to a call (`function cases() {}`,
   * `const cases = () => {}`, a method). It may be run from inside any suite, so tests or suites
   * registered there have an unknown scope.
   */
  const walk = (
    node: TsNode,
    suites: { name: string; tags: string[]; template: boolean }[],
    detached = false,
    isArgument = false
  ): void => {
    // `(fn)`, `fn as T`, `fn!` passed to a call are still that argument.
    if (isArgument && unwrap(node as TsExpression) !== node) {
      walk(unwrap(node as TsExpression), suites, detached, true);
      return;
    }
    if (ts.isFunctionLike(node) && !isArgument) detached = true;
    if (ts.isCallExpression(node)) {
      const keyword = keywordOf(node.expression);
      const [nameArg, configArg] = node.arguments;
      if (TEST_KEYWORDS.includes(keyword) && nameArg && detached) unknown = true;
      if (TEST_KEYWORDS.includes(keyword) && nameArg) {
        const template = ts.isTemplateExpression(nameArg);
        if (!ts.isStringLiteralLike(nameArg) && !template) {
          unknown = true;
        } else if (node.arguments.length >= 2) {
          // A template with ${...}: its tags are known, its runtime name isn't.
          const name = template ? nameArg.getText(file).slice(1, -1) : nameArg.text;
          // With three or more arguments the second is the config; with two it is the callback.
          const configIndex = node.arguments.length >= 3 ? 1 : -1;
          const tags = tagsOf(configIndex === 1 ? configArg : undefined, configIndex === 1);
          // A spread argument (`it('t', ...args)`) hides the runtime argument positions.
          if (node.arguments.some(arg => ts.isSpreadElement(arg))) unknown = true;
          if (keyword === 'describe' || keyword === 'context') {
            // The name and config are evaluated outside the suite; the callback (however wrapped) inside.
            const inner = [...suites, { name, tags, template }];
            // Only an inline function literal is known to run as the suite body. Anything else
            // (`suiteTests`, `fn.bind(x)`, `c ? a : b`, `wrap(...)`) can't be scoped, and parts of it
            // may run outside the suite.
            const callbacks = node.arguments.filter((_arg, i) => i > 0 && i !== configIndex);
            const body = callbacks.length === 1 ? unwrap(callbacks[0]) : undefined;
            if (!body || !(ts.isArrowFunction(body) || ts.isFunctionExpression(body))) {
              unknown = true;
            }
            node.arguments.forEach((arg, i) =>
              walk(arg, i === 0 || i === configIndex ? suites : inner, detached, true)
            );
          } else {
            const test: TestInfo = {
              name,
              tags,
              suiteNames: suites.map(s => s.name),
              suiteTags: suites.flatMap(s => s.tags),
            };
            if (template || suites.some(s => s.template)) test.nameUnknown = true;
            tests.push(test);
            node.arguments.forEach(arg => walk(arg, suites, detached, true));
          }
          return;
        }
      }
      walk(node.expression, suites, detached);
      node.arguments.forEach(arg => walk(arg, suites, detached, true));
      return;
    }
    ts.forEachChild(node, child => walk(child, suites, detached));
  };

  walk(file, []);
  return unknown ? null : tests;
}

/** Which parser parseSpec uses for `ts`, and why, for debug logs. */
export function describeSpecParser(ts: unknown): string {
  if (isUsableTypeScript(ts)) return `TypeScript ${ts.version}`;
  if (ts == null) return 'scanner (typescript not installed)';
  const version = (ts as { version?: unknown }).version;
  const name = typeof version === 'string' ? `typescript ${version}` : 'typescript';
  return `scanner (${name} has no createSourceFile compiler API, as in TypeScript 7)`;
}

/**
 * Tests in a spec: parsed with TypeScript when the project has a usable copy; otherwise parseSpecFile,
 * except for JSX/TSX specs, which it can't read reliably (null: include the spec unfiltered).
 * `onFallback` gets the reason when TypeScript is usable but fails on this spec. After parse errors
 * the spec is kept (null); after any other failure the scanner reads it.
 */
export function parseSpec(
  source: string,
  fileName: string,
  ts: unknown,
  onFallback?: (reason: string) => void
): TestInfo[] | null {
  if (isUsableTypeScript(ts)) {
    try {
      return parseSpecFileWithTypeScript(ts, source, fileName);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      if (error instanceof ParseDiagnosticsError) {
        onFallback?.(`${reason}; keeping the spec`);
        return null;
      }
      // A TypeScript build whose API differs from the one used here: use the scanner.
      onFallback?.(`${reason}; using the scanner`);
    }
  }
  if (/\.[jt]sx$/i.test(fileName)) return null;
  return parseSpecFile(source);
}
