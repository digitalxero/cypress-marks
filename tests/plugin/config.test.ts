import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { plugin } from '../../src/plugin.js';
import { parsePathSpecs } from '../../src/matchers/path-matcher.js';

type Config = Cypress.PluginConfigOptions & { expose?: Record<string, unknown> };
let projectRoot: string;

beforeEach(async () => {
  projectRoot = await mkdtemp(join(tmpdir(), 'cypress-marks-'));
  await writeFile(join(projectRoot, 'auth.cy.js'), `
    describe('Auth', { tags: ['@protect'] }, () => {
      it('login', () => {});
      it('logout', { tags: ['@sso'] }, () => {});
    });
  `);
  await writeFile(join(projectRoot, 'other.cy.js'), `
    it('login', { tags: ['@sso'] }, () => {});
  `);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.doUnmock('typescript');
  await rm(projectRoot, { recursive: true, force: true });
});

function config(values: Partial<Config> = {}): Config {
  return { projectRoot, specPattern: '*.cy.js', env: {}, ...values } as Config;
}

describe('plugin configuration compatibility', () => {
  it.each(['env', 'expose'] as const)('pre-filters specs from %s and publishes browser settings', async (source) => {
    const settings = {
      tags: '@protect and not (@sso or @slow)',
      tests: 'login',
      marksFilterSpecs: true,
      marksOmitFiltered: 'true',
      marksDebug: false,
    };
    const input = config({ [source]: settings });
    const result = await plugin(vi.fn(), input);
    expect(result.specPattern).toEqual([join(projectRoot, 'auth.cy.js')]);
    expect(input.expose).toMatchObject(settings);
    expect(input.env).toMatchObject(settings);
  });

  it('bridges only marks settings and preserves existing exposed values', async () => {
    const input = config({
      env: { tags: '@protect', tests: 'login', marksOmitFiltered: true, apiToken: 'secret' },
      expose: { applicationFlag: 'keep' },
    });
    await plugin(vi.fn(), input);
    expect(input.expose).toEqual({
      applicationFlag: 'keep', tags: '@protect', tests: 'login', marksOmitFiltered: true,
    });
    expect(input.env.apiToken).toBe('secret');
  });

  it('gives expose precedence per key, including false and empty strings', async () => {
    const input = config({
      env: { tags: '@sso', tests: 'login', marksFilterSpecs: true, marksDebug: true, marksOmitFiltered: true },
      expose: { tags: '@protect', tests: '', marksFilterSpecs: false, marksDebug: false, marksOmitFiltered: false },
    });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await plugin(vi.fn(), input);
    expect(input.specPattern).toBe('*.cy.js');
    expect(input.env).toMatchObject(input.expose!);
    expect(log).not.toHaveBeenCalled();
  });

  it('publishes flags even without filter expressions', async () => {
    const input = config({ env: { marksOmitFiltered: true, marksDebug: false } });
    await plugin(vi.fn(), input);
    expect(input.expose).toEqual({ marksOmitFiltered: true, marksDebug: false });
  });

  it.each(['env', 'expose'] as const)('passes path filters from %s to modern and legacy browsers', async (source) => {
    const input = config({ [source]: { spec: 'auth.cy.js::Auth::login' } });
    await plugin(vi.fn(), input);
    expect(input.specPattern).toEqual([join(projectRoot, 'auth.cy.js')]);
    const expected = [{ specFile: join(projectRoot, 'auth.cy.js'), specs: parsePathSpecs('auth.cy.js::Auth::login') }];
    expect(JSON.parse(input.expose!._marksPathFilters as string)).toEqual(expected);
    expect(input.env._marksPathFilters).toBe(input.expose!._marksPathFilters);
  });

  it('honors explicit debug options over expose and env', async () => {
    const input = config({ env: { marksDebug: true }, expose: { marksDebug: true } });
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await plugin(vi.fn(), input, { debug: false });
    expect(input.expose!.marksDebug).toBe(false);
    expect(input.env.marksDebug).toBe(false);
    expect(log).not.toHaveBeenCalled();
  });

  it.each(['env', 'expose'] as const)('publishes raw paths from %s when pre-filtering is unavailable', async (source) => {
    const input = config({ specPattern: undefined, [source]: { spec: 'auth.cy.js::Auth::login' } });
    await plugin(vi.fn(), input);
    expect(JSON.parse(input.expose!._marksPathSpecs as string)).toEqual(parsePathSpecs('auth.cy.js::Auth::login'));
    expect(input.env._marksPathSpecs).toBe(input.expose!._marksPathSpecs);
  });
});

// The plugin with TypeScript mocked out, so specs go through the scanner fallback.
// The plugin imports TypeScript lazily on its first spec, so the mock stays until afterEach.
async function pluginWithoutTypeScript(): Promise<typeof plugin> {
  vi.resetModules();
  vi.doMock('typescript', () => {
    throw new Error('typescript is not installed');
  });
  return (await import('../../src/plugin.js')).plugin;
}

const SMOKE = { env: { tags: '@smoke', marksFilterSpecs: true } };

describe('spec pre-filter keeps specs the scanner must read correctly', () => {
  it('keeps a matching spec whose test is registered from a helper declared inside a suite', async () => {
    await writeFile(join(projectRoot, 'helper.cy.js'), `
      describe('Checkout', () => {
        describe('Card', { tags: ['@smoke'] }, () => {
          cardCases();
        });
        function cardCases() {
          it('pays by card', () => {});
        }
      });
    `);
    const expected = [join(projectRoot, 'helper.cy.js')];
    expect((await plugin(vi.fn(), config(SMOKE))).specPattern).toEqual(expected);
    const scannerPlugin = await pluginWithoutTypeScript();
    expect((await scannerPlugin(vi.fn(), config(SMOKE))).specPattern).toEqual(expected);
  });

  it('keeps a matching spec whose test is registered from a generic helper', async () => {
    await writeFile(join(projectRoot, 'helper.cy.ts'), `
      describe('Checkout', () => {
        describe('Card', { tags: ['@smoke'] }, () => {
          cardCases(['Visa'], { Visa: 'Approved' });
        });
        function cardCases<T extends string>(brands: readonly T[], expected: Record<T, string>) {
          brands.forEach(brand => {
            it(\`accepts \${brand}\`, () => { cy.contains(expected[brand]); });
          });
        }
      });
    `);
    const result = await plugin(vi.fn(), config({ env: { tags: '@smoke', marksFilterSpecs: true }, specPattern: '*.cy.ts' }));
    expect(result.specPattern).toEqual([join(projectRoot, 'helper.cy.ts')]);
  });

  it.each([
    ['a property-valued arrow', 'const lib = {\n          cardCases: () => { it(\'wanted\', () => {}); }\n        };', 'lib.cardCases();'],
    ['a parenthesized arrow', 'const cardCases = (() => { it(\'wanted\', () => {}); });', 'cardCases();'],
    ['a parenthesized function', 'const cardCases = (function () { it(\'wanted\', () => {}); });', 'cardCases();'],
    ['a property-valued function', 'const lib = { cardCases: function () { it(\'wanted\', () => {}); } };', 'lib.cardCases();'],
  ])('keeps a matching spec whose test is registered from %s declared inside a suite', async (_label, helper, call) => {
    await writeFile(join(projectRoot, 'helper.cy.js'), `
      describe('Checkout', () => {
        ${helper}
        describe('Card', { tags: ['@smoke'] }, () => { ${call} });
      });
    `);
    const result = await plugin(vi.fn(), config({ env: { tags: '@smoke', marksFilterSpecs: true } }));
    expect(result.specPattern).toEqual([join(projectRoot, 'helper.cy.js')]);
  });

  it('keeps a matching spec whose test is registered from a same-file helper', async () => {
    await writeFile(join(projectRoot, 'helper.cy.js'), `
      describe('Checkout', { tags: ['@smoke'] }, () => {
        checkoutCases();
      });
      function checkoutCases() {
        it('pays by card', () => {});
      }
    `);
    const expected = [join(projectRoot, 'helper.cy.js')];
    expect((await plugin(vi.fn(), config(SMOKE))).specPattern).toEqual(expected);
    const scannerPlugin = await pluginWithoutTypeScript();
    expect((await scannerPlugin(vi.fn(), config(SMOKE))).specPattern).toEqual(expected);
  });

  it.each([
    ['a regex after for await (...)', 'before(async () => {\n  for await (const line of []) /}/.test(line);\n});'],
    ['a regex after a division operator', 'const x = 1 / /}/.source.length;'],
    ['a regex after postfix ++ and a division operator', 'let n = 1;\nn++ / /}/.source.length;'],
    ['a regex after return and a prefix ++', 'before(() => { return ++/}/.lastIndex; });'],
    ['a regex after typeof and a prefix ++', 'before(() => { const n = typeof ++/}/.lastIndex; });'],
    ['a prefix ++ after a condition, which the scanner leaves unfiltered', 'before(() => { if (ready) ++/}/.lastIndex; });'],
    ['division after a for property and await', 'before(async () => {\n  ({ for: 0 }).for\n  await (1) / (/}/.source.length);\n});'],
    ['a regex after <', 'const ok = 1 < /}/.source.length;'],
    ['a regex after <<', 'const ok = 1 << /}/.source.length;'],
  ])('keeps a matching spec with %s, with and without TypeScript', async (_label, statement) => {
    await writeFile(join(projectRoot, 'regex.cy.js'), `
      describe('S', { tags: ['@smoke'] }, () => {
        ${statement}
        it('wanted', () => {});
      });
    `);
    const expected = [join(projectRoot, 'regex.cy.js')];
    expect((await plugin(vi.fn(), config(SMOKE))).specPattern).toEqual(expected);
    const scannerPlugin = await pluginWithoutTypeScript();
    expect((await scannerPlugin(vi.fn(), config(SMOKE))).specPattern).toEqual(expected);
  });
  it('keeps a nested suite\'s test when a regex after < holds both closing and opening braces, with and without TypeScript', async () => {
    await writeFile(join(projectRoot, 'regex.cy.js'), `
      describe('Outer', () => {
        describe('S', { tags: ['@smoke'] }, () => {
          const ok = 1 < /}{/.source.length;
          it('wanted', () => {});
        });
      });
    `);
    const expected = [join(projectRoot, 'regex.cy.js')];
    expect((await plugin(vi.fn(), config(SMOKE))).specPattern).toEqual(expected);
    const scannerPlugin = await pluginWithoutTypeScript();
    expect((await scannerPlugin(vi.fn(), config(SMOKE))).specPattern).toEqual(expected);
  });

  it('keeps a nested suite\'s test when a regex after < looks like a JSX closing tag, with and without TypeScript', async () => {
    await writeFile(join(projectRoot, 'regex.cy.js'), `
      describe('Outer', () => {
        describe('S', { tags: ['@smoke'] }, () => {
          const n = 1</foo>}{/.source.length;
          it('wanted', () => {});
        });
      });
    `);
    const expected = [join(projectRoot, 'regex.cy.js')];
    expect((await plugin(vi.fn(), config(SMOKE))).specPattern).toEqual(expected);
    const scannerPlugin = await pluginWithoutTypeScript();
    expect((await scannerPlugin(vi.fn(), config(SMOKE))).specPattern).toEqual(expected);
  });

  it('keeps a sibling suite\'s test when a regex opening brace is read as code, with and without TypeScript', async () => {
    await writeFile(join(projectRoot, 'regex.cy.js'), `
      describe('A', { tags: ['@a'] }, () => {
        const ok = 1 < /{/.source.length;
        it('one', () => {});
      });
      describe('B', () => { it('wanted', () => {}); });
    `);
    const notA = { env: { tags: 'not @a', marksFilterSpecs: true } };
    expect((await plugin(vi.fn(), config(notA))).specPattern).toContain(join(projectRoot, 'regex.cy.js'));
    const scannerPlugin = await pluginWithoutTypeScript();
    expect((await scannerPlugin(vi.fn(), config(notA))).specPattern).toContain(join(projectRoot, 'regex.cy.js'));
  });
});

describe('spec pre-filter debug logging', () => {
  it('names the spec parser in use under marksDebug', async () => {
    const logs: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((...args) => { logs.push(args.join(' ')); });
    try {
      const debug = { env: { tags: '@smoke', marksFilterSpecs: true, marksDebug: true } };
      await plugin(vi.fn(), config(debug));
      expect(logs).toContain(`[cypress-marks] Spec parser: TypeScript ${ts.version}`);
      logs.length = 0;
      const scannerPlugin = await pluginWithoutTypeScript();
      await scannerPlugin(vi.fn(), config(debug));
      expect(logs).toContain('[cypress-marks] Spec parser: scanner (typescript not installed)');
    } finally {
      spy.mockRestore();
    }
  });
});

describe('spec pre-filter keeps TSX specs whose metadata TypeScript cannot resolve', () => {
  it.each([
    ['a config held in a variable', "const config = { tags: ['@smoke'] };\nit('wanted', config, () => {});"],
    [
      'a suite config held in a variable',
      "const config = { tags: ['@smoke'] };\ndescribe('S', config, () => { it('wanted', () => {}); });",
    ],
    ['a config from a call', "it('wanted', smokeConfig(), () => {});"],
    ['a computed tags key', "it('wanted', { ['tags']: ['@smoke'] }, () => {});"],
    ['a tags getter', "it('wanted', { get tags() { return ['@smoke']; } }, () => {});"],
    ['a dynamic computed key', "it('wanted', { tags: [], [key]: ['@smoke'] }, () => {});"],
    [
      'a conditional with a named callback',
      "function cases() { it('wanted', () => {}); }\ndescribe('S', { tags: ['@smoke'] }, true ? cases : () => {});",
    ],
    [
      'a wrapped named callback beside an inline function',
      "function cases() { it('wanted', () => {}); }\ndescribe('S', { tags: ['@smoke'] }, wrap(cases, { setup: () => {} }));",
    ],
    [
      'an inline function run with call',
      "function cases() { it('wanted', () => {}); }\ndescribe('S', { tags: ['@smoke'] }, (() => cases).call(null));",
    ],
    ['a spread config and callback', "it('wanted', ...[{ tags: ['@smoke'] }, () => {}]);"],
    [
      'an inline function bound to an object receiver',
      "import { cases } from './cases';\nit('other', { tags: ['@slow'] }, () => {});\ndescribe('S', { tags: ['@smoke'] }, (function () { this.cases(); }).bind({ cases }));",
    ],
    [
      'an inline function bound to a named receiver',
      "import { cases } from './cases';\nit('other', { tags: ['@slow'] }, () => {});\ndescribe('S', { tags: ['@smoke'] }, (function () { this(); }).bind(cases));",
    ],
    [
      'a test registered from a same-file helper',
      "describe('S', { tags: ['@smoke'] }, () => { cases(); });\nfunction cases() { it('wanted', () => {}); }",
    ],
  ])('keeps a spec with %s', async (_label, source) => {
    await writeFile(join(projectRoot, 'spec.cy.tsx'), source);
    const result = await plugin(vi.fn(), config({ ...SMOKE, specPattern: '*.cy.tsx' }));
    expect(result.specPattern).toEqual([join(projectRoot, 'spec.cy.tsx')]);
  });

  it('keeps a spec whose suite callback expression registers a test outside the suite', async () => {
    await writeFile(
      join(projectRoot, 'spec.cy.tsx'),
      "describe('S', { tags: ['@smoke'] }, it('outside', () => {}) ? () => {} : () => {});"
    );
    const result = await plugin(
      vi.fn(),
      config({ env: { tags: 'not @smoke', marksFilterSpecs: true }, specPattern: '*.cy.tsx' })
    );
    expect(result.specPattern).toEqual([join(projectRoot, 'spec.cy.tsx')]);
  });

  it('still excludes a spec whose statically computed tags do not match', async () => {
    await writeFile(join(projectRoot, 'spec.cy.tsx'), "it('other', { ['tags']: ['@slow'] }, () => {});");
    const result = await plugin(vi.fn(), config({ ...SMOKE, specPattern: '*.cy.tsx' }));
    expect(result.specPattern).toEqual([]);
  });
});
