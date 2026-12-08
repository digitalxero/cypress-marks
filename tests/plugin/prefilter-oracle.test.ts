import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { plugin } from '../../src/plugin.js';
import { register } from '../../src/register.js';

/**
 * The pre-filter must never drop a spec in which the browser would run a test.
 *
 * Each fixture is checked two ways with the same filters:
 * - the real register() wraps a small stand-in for Mocha, the fixture is
 *   executed, and the tests that would actually run are counted;
 * - the real plugin() pre-filters the fixture on disk.
 * `kept` pins the plugin's answer, so the pre-filter is also shown to still
 * drop specs it can read.
 */

type Filters = { tags?: string; tests?: string };

interface Fixture {
  name: string;
  file: string;
  source: string;
  checks: { filters: Filters; kept: boolean }[];
}

const fixtures: Fixture[] = [
  {
    name: 'sibling suites: a tagged suite does not tag the suite after it',
    file: 'siblings.cy.js',
    source: `
      describe('A', { tags: ['@a'] }, () => { it('one', () => {}); });
      describe('B', () => { it('two', () => {}); });
    `,
    checks: [
      { filters: { tags: 'not @a' }, kept: true },
      { filters: { tags: '@a' }, kept: true },
      { filters: { tags: '@a', tests: 'two' }, kept: false },
      { filters: { tags: '@other' }, kept: false },
    ],
  },
  {
    name: 'nested suites: inner tags end with the inner suite',
    file: 'nested.cy.js',
    source: `
      describe('A', { tags: ['@a'] }, () => {
        describe('B', { tags: ['@b'] }, () => { it('inner', () => {}); });
        it('outer', { tags: ['@c'] }, () => {});
      });
    `,
    checks: [
      { filters: { tags: '@a and not @b' }, kept: true },
      { filters: { tags: '@b and @c' }, kept: false },
      { filters: { tests: 'B and inner' }, kept: true },
      { filters: { tests: 'B and outer' }, kept: false },
    ],
  },
  {
    name: 'brackets in strings, comments and regexes do not end a suite',
    file: 'brackets.cy.js',
    source: `
      describe('S', { tags: ['@smoke'] }, () => {
        const text = '}) {'; // }
        /* } */
        const ok = 1 < /}/.source.length, n = 1 / /{/.source.length;
        before(() => { return ++/}/.lastIndex; });
        it('wanted', () => {});
      });
      describe('T', () => { it('other', () => {}); });
    `,
    checks: [
      { filters: { tags: '@smoke' }, kept: true },
      { filters: { tags: 'not @smoke' }, kept: true },
      { filters: { tags: '@smoke', tests: 'other' }, kept: false },
    ],
  },
  {
    name: 'names with escapes and names built at run time',
    file: 'names.cy.js',
    source: `
      describe('S', () => {
        it('doesn\\'t fail', () => {});
        ['admin', 'guest'].forEach(role => {
          it(\`opens for \${role}\`, { tags: ['@roles'] }, () => {});
        });
      });
    `,
    checks: [
      { filters: { tests: "doesn't" }, kept: true },
      { filters: { tests: 'admin' }, kept: true },
      { filters: { tests: 'admin', tags: 'not @roles' }, kept: false },
    ],
  },
  {
    name: 'a shared helper registers its tests in whichever suite calls it',
    file: 'helper.cy.js',
    source: `
      function shared() { it('wanted', () => {}); }
      describe('S', { tags: ['@smoke'] }, () => { shared(); });
      describe('O', () => { it('other', () => {}); });
    `,
    checks: [
      { filters: { tags: '@smoke' }, kept: true },
      { filters: { tests: 'S and wanted' }, kept: true },
    ],
  },
  {
    name: 'a suite factory tags the tests handed to it',
    file: 'factory.cy.js',
    source: `
      function smokeSuite(body) { describe('Smoke', { tags: ['@smoke'] }, body); }
      smokeSuite(() => { it('wanted', () => {}); });
    `,
    checks: [{ filters: { tags: '@smoke' }, kept: true }],
  },
  {
    name: 'a helper from another file registers tests in the suite that calls it',
    file: 'imported-helper.cy.js',
    source: `
      describe('S', { tags: ['@smoke'] }, () => { sharedExamples(); });
      describe('O', () => { it('other', () => {}); });
    `,
    checks: [
      { filters: { tags: '@smoke' }, kept: true },
      { filters: { tests: 'S and shared' }, kept: true },
    ],
  },
  {
    name: 'hooks, setup calls and pending suites do not get in the way',
    file: 'hooks.cy.js',
    source: `
      Cypress.on('uncaught:exception', () => false);
      const admin = { name: 'admin' };
      describe('S', { tags: ['@slow'] }, () => {
        before(() => { cy.task('seed'); });
        beforeEach(function () { cy.login(admin); });
        xit('pending', () => {});
        it('wanted', () => { cy.visit('/'); });
      });
    `,
    checks: [
      { filters: { tags: '@slow' }, kept: true },
      { filters: { tags: 'not @slow' }, kept: false },
    ],
  },
  {
    name: 'configs and tags held in variables',
    file: 'variables.cy.js',
    source: `
      const TAGS = { SMOKE: '@smoke' };
      const slow = { tags: ['@slow'] };
      describe('S', { tags: [TAGS.SMOKE] }, () => { it('one', () => {}); });
      it('two', slow, () => {});
    `,
    checks: [
      { filters: { tags: '@smoke' }, kept: true },
      { filters: { tags: '@slow' }, kept: true },
    ],
  },
  {
    name: 'keys that only look like tags',
    file: 'lookalikes.cy.js',
    source: `
      describe('S', { env: { tags: ['@slow'], api: { retries: 2 } } }, () => {
        it('wanted', { excludeTags: ['@slow'] }, () => {});
      });
    `,
    checks: [
      { filters: { tags: 'not @slow' }, kept: true },
      { filters: { tags: '@slow' }, kept: false },
    ],
  },
  {
    name: '.only runs whatever the filters say',
    file: 'only.cy.js',
    source: `
      describe('S', { tags: ['@slow'] }, () => {
        it.only('focused', () => {});
        it('other', () => {});
      });
    `,
    checks: [{ filters: { tags: 'not @slow' }, kept: true }],
  },
  {
    name: 'describe.only does not pass its tags on in the browser',
    file: 'describe-only.cy.js',
    source: `describe.only('S', { tags: ['@slow'] }, () => { it('wanted', () => {}); });`,
    checks: [{ filters: { tags: 'not @slow' }, kept: true }],
  },
  {
    name: 'a spec with only pending tests is left to the browser',
    file: 'pending.cy.js',
    source: `it('todo'); it('todo with config', { tags: ['@smoke'] });`,
    checks: [{ filters: { tags: '@smoke' }, kept: true }],
  },
  {
    name: 'TypeScript syntax',
    file: 'typed.cy.ts',
    source: `
      const id = <const T,>(x: T): T => x;
      describe('S', { tags: ['@a'] } satisfies object, function (this: unknown): void {
        it('typed', { tags: ['@b'] as const }, (): void => { id(<unknown>1); });
      });
      describe('T', () => { it('other', () => {}); });
    `,
    checks: [
      { filters: { tags: '@a and @b' }, kept: true },
      { filters: { tags: 'not @a' }, kept: true },
      { filters: { tags: '@b and not @a' }, kept: false },
    ],
  },
  {
    name: 'TSX with text a scanner would trip on',
    file: 'component.cy.tsx',
    source: `
      describe('Cart', { tags: ['@a'] }, () => {
        it('shows the empty state', () => {
          cy.mount(<p>You don't have items :) see http://x.test/a {1 + 1}</p>);
          cy.mount(<Btn on={() => {}} />);
        });
      });
      describe('Other', () => { it('plain', () => {}); });
    `,
    checks: [
      { filters: { tags: '@a' }, kept: true },
      { filters: { tags: 'not @a' }, kept: true },
      { filters: { tags: '@a', tests: 'plain' }, kept: false },
    ],
  },
];

/** Titles of the tests the browser would run for a spec, using the real register(). */
function testsThatRun(fixture: Fixture, filters: Filters): string[] {
  const ran: string[] = [];
  let skipDepth = 0;
  const run = (title: string, ...rest: unknown[]) => {
    if (typeof rest.at(-1) === 'function' && skipDepth === 0) ran.push(title);
  };
  const suite = (_title: string, ...rest: unknown[]) => {
    const callback = rest.find(arg => typeof arg === 'function') as (() => void) | undefined;
    callback?.call({});
  };
  const skippedSuite = (title: string, ...rest: unknown[]) => {
    skipDepth++;
    try {
      suite(title, ...rest);
    } finally {
      skipDepth--;
    }
  };
  const mochaIt = Object.assign(run, { only: run, skip: () => {} });
  const mochaDescribe = Object.assign(suite, { only: suite, skip: skippedSuite });
  const chain: unknown = new Proxy(() => chain, { get: () => chain });

  vi.stubGlobal('Cypress', {
    expose: (key: string) => (filters as Record<string, unknown>)[key],
    env: () => undefined,
    spec: { relative: fixture.file, absolute: `/project/${fixture.file}` },
    on: () => {},
  });
  vi.stubGlobal('it', mochaIt);
  vi.stubGlobal('specify', mochaIt);
  vi.stubGlobal('describe', mochaDescribe);
  vi.stubGlobal('context', mochaDescribe);
  vi.stubGlobal('before', () => {});
  vi.stubGlobal('beforeEach', () => {});
  vi.stubGlobal('cy', chain);
  vi.stubGlobal('React', { createElement: () => ({}) });
  vi.stubGlobal('Btn', () => null);
  vi.stubGlobal('xit', () => {});
  // Stands in for a shared-test helper imported from another file.
  vi.stubGlobal('sharedExamples', () => {
    (globalThis as unknown as { it: (title: string, fn: () => void) => void }).it('shared', () => {});
  });
  try {
    register();
    const { outputText } = ts.transpileModule(fixture.source, {
      fileName: fixture.file,
      compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
    });
    new Function(outputText)();
  } finally {
    vi.unstubAllGlobals();
  }
  return ran;
}

let projectRoot: string;

beforeEach(async () => {
  projectRoot = await mkdtemp(join(tmpdir(), 'cypress-marks-oracle-'));
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await rm(projectRoot, { recursive: true, force: true });
});

/** Whether the real plugin() keeps the spec when pre-filtering with these filters. */
async function keptByPreFilter(fixture: Fixture, filters: Filters): Promise<boolean> {
  await writeFile(join(projectRoot, fixture.file), fixture.source);
  const result = await plugin(vi.fn(), {
    projectRoot,
    specPattern: fixture.file,
    env: { ...filters, marksFilterSpecs: true },
  } as unknown as Cypress.PluginConfigOptions);
  return ([] as string[]).concat(result.specPattern).includes(join(projectRoot, fixture.file));
}

describe('spec pre-filter never drops a spec the browser would run a test in', () => {
  const cases = fixtures.flatMap(fixture =>
    fixture.checks.map(check => ({ fixture, ...check, label: `${fixture.name} | ${JSON.stringify(check.filters)}` }))
  );

  it.each(cases)('$label', async ({ fixture, filters, kept }) => {
    const ran = testsThatRun(fixture, filters);
    const actuallyKept = await keptByPreFilter(fixture, filters);

    if (ran.length > 0) {
      expect(actuallyKept, `dropped a spec that runs: ${ran.join(', ')}`).toBe(true);
    }
    expect(actuallyKept).toBe(kept);
  });

  it('has fixtures on both sides of the line', () => {
    const answers = fixtures.flatMap(fixture => fixture.checks.map(check => check.kept));
    expect(answers).toContain(true);
    expect(answers).toContain(false);
  });
});
