import { describe, it, expect } from 'vitest';
import { parseSpec, type TestInfo } from '../../src/spec-parser.js';

/** The tests of a spec that must be readable. */
function tests(source: string, fileName = 'a.cy.ts'): TestInfo[] {
  const metadata = parseSpec(source, fileName);
  if (!metadata.known) throw new Error(`expected a readable spec, got: ${metadata.reason}`);
  return metadata.tests;
}

/** One line per test: `Suite > name [inherited and own tags]`. */
function summary(source: string, fileName = 'a.cy.ts'): string[] {
  return tests(source, fileName).map(
    test => `${[...test.suiteNames, test.name].join(' > ')} [${[...test.suiteTags, ...test.tags].join(' ')}]`
  );
}

/** Why a spec that must be included unfiltered could not be read. */
function unknownReason(source: string, fileName = 'a.cy.ts'): string {
  const metadata = parseSpec(source, fileName);
  if (metadata.known) throw new Error(`expected an unreadable spec, got ${JSON.stringify(metadata.tests)}`);
  return metadata.reason;
}

describe('parseSpec: tests, suites and tags', () => {
  it('reads a test with no tags', () => {
    expect(tests(`describe('Suite', () => { it('should work', () => {}); });`)).toEqual([
      { name: 'should work', tags: [], suiteNames: ['Suite'], suiteTags: [] },
    ]);
  });

  it('reads tags on a test and on its suite', () => {
    expect(tests(`
      describe('Suite', { tags: ['@regression'] }, () => {
        it('should work', { tags: ['@smoke', "@fast"] }, () => {});
      });
    `)).toEqual([
      { name: 'should work', tags: ['@smoke', '@fast'], suiteNames: ['Suite'], suiteTags: ['@regression'] },
    ]);
  });

  it('inherits names and tags from every parent suite', () => {
    expect(summary(`
      describe('Outer', { tags: ['@smoke'] }, () => {
        describe('Inner', { tags: ['@fast'] }, () => {
          it('test', { tags: ['@critical'] }, () => {});
        });
      });
    `)).toEqual(['Outer > Inner > test [@smoke @fast @critical]']);
  });

  it('reads context and specify like describe and it', () => {
    expect(summary(`
      context('Suite', { tags: ['@smoke'] }, () => {
        specify('test', { tags: ['@fast'] }, () => {});
      });
    `)).toEqual(['Suite > test [@smoke @fast]']);
  });

  it('reads calls on globalThis and window', () => {
    expect(summary(`
      globalThis.describe('S', { tags: ['@a'] }, () => { window.it('t', () => {}); });
    `)).toEqual(['S > t [@a]']);
  });

  it('reads .skip like a plain call', () => {
    expect(summary(`
      describe.skip('Suite', { tags: ['@smoke'] }, () => {
        it.skip('skipped', { tags: ['@fast'] }, () => {});
        it('active', () => {});
      });
    `)).toEqual(['Suite > skipped [@smoke @fast]', 'Suite > active [@smoke]']);
  });

  it('reads a real-world spec with hooks', () => {
    expect(summary(`
      describe('Accessibility Tests', { tags: ['@accessibility'] }, () => {
        beforeEach(() => {
          cy.visit('/');
        });

        it('should have no violations on home page', () => {
          cy.checkA11y();
        });

        it('should have proper heading structure', { tags: ['@critical'] }, () => {
          cy.get('h1').should('exist');
        });
      });
    `)).toEqual([
      'Accessibility Tests > should have no violations on home page [@accessibility]',
      'Accessibility Tests > should have proper heading structure [@accessibility @critical]',
    ]);
  });

  it('ignores pending tests, which never run', () => {
    expect(summary(`
      it('todo');
      it('todo with config', { tags: ['@smoke'] });
      it('real', () => {});
    `)).toEqual(['real []']);
  });

  it('keeps a test whose callback is defined elsewhere', () => {
    expect(summary(`
      it('one', body);
      it('two', { tags: ['@a'] }, body);
    `)).toEqual(['one []', 'two [@a]']);
  });

  it('reads function, async and expression-bodied suite callbacks', () => {
    expect(summary(`
      describe('F', { tags: ['@f'] }, function () { it('one', () => {}); });
      describe('A', { tags: ['@a'] }, async () => { it('two', () => {}); });
      describe('E', { tags: ['@e'] }, () => it('three', () => {}));
      it('four', () => {});
    `)).toEqual(['F > one [@f]', 'A > two [@a]', 'E > three [@e]', 'four []']);
  });
});

describe('parseSpec: suite scope', () => {
  it('does not leak a suite into the sibling after it', () => {
    expect(summary(`
      describe('A', { tags: ['@a'] }, () => { it('one', () => {}); });
      describe('B', () => { it('two', () => {}); });
      it('three', () => {});
    `)).toEqual(['A > one [@a]', 'B > two []', 'three []']);
  });

  it('returns to the outer suite after a nested one', () => {
    expect(summary(`
      describe('A', { tags: ['@a'] }, () => {
        it('test in A', () => {});
        describe('B', { tags: ['@b'] }, () => {
          it('test in B', () => {});
        });
        it('another test in A', () => {});
      });
    `)).toEqual(['A > test in A [@a]', 'A > B > test in B [@a @b]', 'A > another test in A [@a]']);
  });

  it.each([
    ['a brace in a string', `const s = '}';`],
    ['a brace in a template', 'const s = `}${1}{`;'],
    ['a brace in a line comment', `// }`],
    ['a brace in a block comment', `/* } */`],
    ['a brace in a regex', `const re = /}/;`],
    ['a regex after a comparison', `const ok = 1 < /}/.source.length;`],
    ['a regex after a shift', `const n = 1 << /}/.source.length;`],
    ['a regex after return ++', `before(() => { return ++/}/.lastIndex; });`],
    ['a regex after for await', `before(async () => { for await (const x of []) /}/.test(x); });`],
    ['a regex after a division', `const x = 1 / /}/.source.length;`],
    ['an unbalanced parenthesis in a string', `const s = ')';`],
  ])('keeps the suite open past %s', (_label, statement) => {
    expect(summary(`
      describe('S', { tags: ['@smoke'] }, () => {
        ${statement}
        it('wanted', () => {});
      });
      describe('T', () => { it('other', () => {}); });
    `)).toEqual(['S > wanted [@smoke]', 'T > other []']);
  });

  it('ignores calls in comments and strings', () => {
    expect(summary(`
      // describe('Commented', { tags: ['@x'] }, () => {
      /* it('in a block comment', () => {}); */
      const text = "it('in a string', () => {})";
      it('real', () => {}); // it('trailing', () => {});
    `)).toEqual(['real []']);
  });

  it('evaluates the name and config outside the suite they belong to', () => {
    // The inner call runs while the arguments are evaluated, before S is entered.
    expect(summary(`
      describe('S', { tags: ['@smoke'], env: { n: [1].map(() => it('outside', () => {})) } }, () => {
        it('inside', () => {});
      });
    `)).toEqual(['outside []', 'S > inside [@smoke]']);
  });

  it('follows loops that run their callback in place', () => {
    expect(summary(`
      describe('S', { tags: ['@smoke'] }, () => {
        ['a', 'b'].forEach(() => { it('each', () => {}); });
        Cypress._.times(2, () => it('times', () => {}));
        for (const x of [1]) { it('for-of', () => {}); }
        if (ready) { it('conditional', () => {}); }
        (() => { it('iife', () => {}); })();
      });
    `)).toEqual([
      'S > each [@smoke]',
      'S > times [@smoke]',
      'S > for-of [@smoke]',
      'S > conditional [@smoke]',
      'S > iife [@smoke]',
    ]);
  });
});

describe('parseSpec: names', () => {
  it('reads escapes the way the runtime sees them', () => {
    expect(tests(`it('doesn\\'t fail', () => {}); it("tab\\there", () => {}); it(\`plain\`, () => {});`)
      .map(test => test.name)).toEqual(["doesn't fail", 'tab\there', 'plain']);
  });

  it.each([
    ['a template with a value', 'it(`opens for ${role}`, { tags: ["@a"] }, () => {});'],
    ['a concatenation', `it('opens for ' + role, { tags: ['@a'] }, () => {});`],
    ['a variable', `it(title, { tags: ['@a'] }, () => {});`],
  ])('flags %s as a name only known at run time, keeping its tags', (_label, source) => {
    const [test] = tests(source);
    expect(test.nameUnknown).toBe(true);
    expect(test.tags).toEqual(['@a']);
  });

  it('flags every test under a suite whose name is only known at run time', () => {
    const parsed = tests('describe(`Role ${role}`, { tags: ["@a"] }, () => { it("t", () => {}); });');
    expect(parsed).toHaveLength(1);
    expect(parsed[0].nameUnknown).toBe(true);
    expect(parsed[0].suiteTags).toEqual(['@a']);
  });

  it('does not flag literal names', () => {
    expect(tests(`describe('S', () => { it('t', () => {}); });`)[0].nameUnknown).toBeUndefined();
  });
});

describe('parseSpec: config', () => {
  it.each([
    ['a quoted key', `{ 'tags': ['@a'] }`],
    ['a statically computed key', `{ ['tags']: ['@a'] }`],
    ['a template key and tag', '{ [`tags`]: [`@a`] }'],
    ['other keys beside it', `{ retries: 2, env: { api: { retries: 2 } }, tags: ['@a'], 0: 'zero' }`],
    ['a repeated key, where the last wins', `{ tags: ['@old'], tags: ['@a'] }`],
    ['as const', `{ tags: ['@a'] as const }`],
    ['satisfies on the config', `{ tags: ['@a'] } satisfies Cypress.TestConfigOverrides`],
    ['as on the config', `{ tags: ['@a'] } as Cypress.TestConfigOverrides`],
  ])('reads tags given with %s', (_label, config) => {
    expect(summary(`it('t', ${config}, () => {});`)).toEqual(['t [@a]']);
  });

  it('reads only the top-level tags key', () => {
    expect(summary(`
      it('nested', { env: { tags: ['@slow'] } }, () => {});
      it('suffix', { excludeTags: ['@slow'] }, () => {});
      it('empty', { tags: [] }, () => {});
    `)).toEqual(['nested []', 'suffix []', 'empty []']);
  });

  it.each([
    ['a config in a variable', `it('t', config, () => {});`, 'not an object literal'],
    ['a config from a call', `it('t', smoke(), () => {});`, 'not an object literal'],
    ['a suite config in a variable', `describe('S', config, () => { it('t', () => {}); });`, 'not an object literal'],
    ['tags from a constant', `it('t', { tags: [TAGS.SMOKE] }, () => {});`, 'literal list of @ strings'],
    ['tags in a variable', `it('t', { tags: TAGS }, () => {});`, 'not a literal list'],
    ['shorthand tags', `it('t', { tags }, () => {});`, 'not a literal list'],
    ['a string instead of a list', `it('t', { tags: '@smoke' }, () => {});`, 'not a literal list'],
    ['spread tags', `it('t', { tags: ['@a', ...more] }, () => {});`, 'literal list of @ strings'],
    ['a tag with a value in it', 'it("t", { tags: [`@${env}`] }, () => {});', 'literal list of @ strings'],
    ['a tag without @, which the browser rejects', `it('t', { tags: ['smoke'] }, () => {});`, 'literal list of @ strings'],
    ['a spread config', `it('t', { ...base }, () => {});`, 'spread'],
    ['a dynamic key', `it('t', { tags: [], [key]: ['@a'] }, () => {});`, 'computed key'],
    ['a tags getter', `it('t', { get tags() { return ['@a']; } }, () => {});`, 'getter or a method'],
    ['a tags method', `it('t', { tags() { return ['@a']; } }, () => {});`, 'getter or a method'],
  ])('gives up on %s', (_label, source, reason) => {
    expect(unknownReason(source)).toContain(reason);
  });
});

describe('parseSpec: registrations it cannot place', () => {
  it.each([
    ['a named suite callback', `describe('S', { tags: ['@a'] }, cases);`],
    ['a named suite callback with no config', `describe('S', cases);`],
    ['a wrapped suite callback', `describe('S', wrap(() => { it('t', () => {}); }));`],
    ['a conditional suite callback', `describe('S', ok ? () => {} : () => {});`],
    ['a bound suite callback', `describe('S', function () { it('t', () => {}); }.bind(this));`],
  ])('gives up on %s', (_label, source) => {
    expect(unknownReason(source)).toContain('not written inline');
  });

  it.each([
    ['a function declaration', `function shared() { it('t', () => {}); }\ndescribe('S', { tags: ['@a'] }, () => { shared(); });`],
    ['an arrow function in a constant', `const shared = () => { it('t', () => {}); };\ndescribe('S', () => { shared(); });`],
    ['an object method', `const page = { tests() { it('t', () => {}); } };\ndescribe('S', () => { page.tests(); });`],
    ['a class method', `class Page { tests() { it('t', () => {}); } }`],
    ['a helper declared inside the suite', `describe('S', () => { const check = n => it('t ' + n, () => {}); check(1); });`],
    ['a suite factory', `function forRole(role, body) { describe('as admin', { tags: ['@admin'] }, body); }`],
    ['a callback handed to a custom wrapper', `withViewport('mobile', () => { it('t', () => {}); });`],
    ['a callback handed to a method that only shares a hook name', `users.before(() => { it('t', () => {}); });`],
  ])('gives up on a test registered from %s', (_label, source) => {
    expect(unknownReason(source)).toContain('runs somewhere else');
  });

  it('still reads specs whose helpers register nothing', () => {
    expect(summary(`
      function login(user) { cy.visit('/login'); }
      const api = { get: () => cy.request('/api') };
      describe('S', { tags: ['@a'] }, () => {
        beforeEach(() => { login('admin'); });
        it('t', () => { cy.get('button').each(($el) => { cy.wrap($el).click(); }); });
      });
    `)).toEqual(['S > t [@a]']);
  });

  it.each([
    ['an imported helper', `import { sharedTests } from './shared';\ndescribe('S', { tags: ['@a'] }, () => { sharedTests(); });`, 'sharedTests()'],
    ['a helper on an object', `describe('S', { tags: ['@a'] }, () => { shared.tests('admin'); });`, 'shared.tests()'],
    ['an awaited helper', `describe('S', { tags: ['@a'] }, async () => { await sharedTests(); });`, 'sharedTests()'],
    ['a helper at the top of the file', `registerSmokeSuite();\nit('t', () => {});`, 'registerSmokeSuite()'],
    ['a loop over a helper', `describe('S', () => { roles.forEach(registerRoleTests); });`, 'roles.forEach()'],
    ['a parameterised test builder', `it.each([1, 2])('adds %d', () => {});`, 'it.each([1, 2])()'],
    ['a local helper that registers hooks', `function setup() { beforeEach(() => {}); }\ndescribe('S', () => { setup(); it('t', () => {}); });`, 'setup()'],
  ])('gives up on a statement that calls %s where tests are registered', (_label, source, call) => {
    expect(unknownReason(source)).toContain(`${call} is called where tests are registered`);
  });

  it('reads past calls that cannot register a test that runs', () => {
    expect(summary(`
      const users = require('./users');
      require('./commands');
      Cypress.on('uncaught:exception', () => false);
      console.log('loading');
      const admin = makeUser('admin');
      describe('S', { tags: ['@a'] }, () => {
        const page = new Page(makeUser('guest'));
        this.timeout(5000);
        before(() => { seed(); it('never registered', () => {}); });
        beforeEach(function () { login(admin); });
        afterEach(() => cleanup());
        xit('pending', () => {});
        xdescribe('Pending', () => { it('inside pending', () => {}); });
        it('t', () => { helper(); page.open(); });
      });
    `)).toEqual(['S > t [@a]']);
  });

  it.each([
    ['it.only', `it.only('t', { tags: ['@a'] }, () => {});`],
    ['describe.only', `describe.only('S', { tags: ['@a'] }, () => { it('t', () => {}); });`],
  ])('gives up on %s, which bypasses the browser filter', (label, source) => {
    expect(unknownReason(source)).toContain(`${label} is used`);
  });

  it('gives up on spread arguments', () => {
    expect(unknownReason(`it('t', ...args);`)).toContain('spread arguments');
  });
});

describe('parseSpec: languages', () => {
  it('reads TypeScript', () => {
    expect(summary(`
      import type { Role } from './roles';
      const id = <const T,>(x: T): T => x;
      enum Mode { A, B }
      describe('S', { tags: ['@a'] } satisfies Cypress.SuiteConfigOverrides, function (this: Mocha.Suite): void {
        const el = <HTMLElement>document.body;
        it('t', (): void => { using lock = acquire(); });
      });
    `, 'a.cy.ts')).toEqual(['S > t [@a]']);
  });

  it('reads TSX, including text a scanner would trip on', () => {
    expect(summary(`
      describe('Cart', { tags: ['@a'] }, () => {
        it('shows the empty state', () => {
          cy.mount(<p>You don't have items :) see http://x.test/a {count}</p>);
          cy.mount(<Btn on={go} />);
        });
      });
      describe('Other', () => { it('t', () => {}); });
    `, 'a.cy.tsx')).toEqual(['Cart > shows the empty state [@a]', 'Other > t []']);
  });

  it('reads JSX in .jsx and in plain .js specs', () => {
    const source = `describe('S', { tags: ['@a'] }, () => { it('t', () => { cy.mount(<App name="x" />); }); });`;
    expect(summary(source, 'a.cy.jsx')).toEqual(['S > t [@a]']);
    expect(summary(source, 'a.cy.js')).toEqual(['S > t [@a]']);
  });

  it('reads Flow annotations in JavaScript', () => {
    expect(summary(`
      const double = (x: number): number => x * 2;
      describe('S', { tags: ['@a'] }, () => { it('t', () => {}); });
    `, 'a.cy.js')).toEqual(['S > t [@a]']);
  });

  it('reads CommonJS and ES module specs', () => {
    expect(summary(`const x = require('x'); it('cjs', () => {});`, 'a.cy.js')).toEqual(['cjs []']);
    expect(summary(`import x from 'x'; await x; it('esm', () => {});`, 'a.cy.mjs')).toEqual(['esm []']);
  });

  it.each([
    ['a syntax error', `describe('S', () => {\n  const x = ;\n  it('t', () => {});\n});`, 'a.cy.ts'],
    ['an unclosed suite', `describe('S', () => {\n  it('t', () => {});\n`, 'a.cy.js'],
    ['a Gherkin feature file', `Feature: Login\n  Scenario: ok\n    Given a user`, 'login.feature'],
    ['JSX in a .ts spec', `it('t', () => { cy.mount(<App />); });`, 'a.cy.ts'],
  ])('gives up on %s instead of guessing', (_label, source, fileName) => {
    expect(unknownReason(source, fileName)).toContain('syntax not understood');
  });

  it('reports no tests for a spec that registers none', () => {
    expect(tests(`export const helper = () => 1;`)).toEqual([]);
  });
});
