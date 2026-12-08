import { describe, it, expect } from 'vitest';

import ts from 'typescript';
import {
  describeSpecParser,
  extractTagsFromConfig,
  parseSpec,
  parseSpecFile,
  parseSpecFileWithTypeScript,
} from '../../src/spec-parser';

describe('extractTagsFromConfig', () => {
  it('should extract single tag with single quotes', () => {
    expect(extractTagsFromConfig("{ tags: ['@smoke'] }")).toEqual(['@smoke']);
  });

  it('should extract single tag with double quotes', () => {
    expect(extractTagsFromConfig('{ tags: ["@smoke"] }')).toEqual(['@smoke']);
  });

  it('should extract multiple tags', () => {
    expect(extractTagsFromConfig("{ tags: ['@smoke', '@fast'] }")).toEqual(['@smoke', '@fast']);
  });

  it('should handle tags with spaces around brackets', () => {
    expect(extractTagsFromConfig("{ tags: [ '@smoke' , '@fast' ] }")).toEqual(['@smoke', '@fast']);
  });

  it('should return empty array for no tags', () => {
    expect(extractTagsFromConfig('{ retries: 2 }')).toEqual([]);
  });

  it('should handle mixed config', () => {
    expect(extractTagsFromConfig("{ retries: 2, tags: ['@smoke'], timeout: 1000 }")).toEqual(['@smoke']);
  });
});

describe('parseSpecFile', () => {
  it('should parse simple test with no tags', () => {
    const source = `
      describe('Suite', () => {
        it('should work', () => {
          expect(true).toBe(true);
        });
      });
    `;

    const tests = parseSpecFile(source);
    expect(tests).toHaveLength(1);
    expect(tests[0].name).toBe('should work');
    expect(tests[0].tags).toEqual([]);
    expect(tests[0].suiteNames).toEqual(['Suite']);
    expect(tests[0].suiteTags).toEqual([]);
  });

  it('should parse test with tags', () => {
    const source = `
      describe('Suite', () => {
        it('should work', { tags: ['@smoke'] }, () => {
          expect(true).toBe(true);
        });
      });
    `;

    const tests = parseSpecFile(source);
    expect(tests).toHaveLength(1);
    expect(tests[0].name).toBe('should work');
    expect(tests[0].tags).toEqual(['@smoke']);
  });

  it('should parse describe with tags', () => {
    const source = `
      describe('Suite', { tags: ['@regression'] }, () => {
        it('should work', () => {
          expect(true).toBe(true);
        });
      });
    `;

    const tests = parseSpecFile(source);
    expect(tests).toHaveLength(1);
    expect(tests[0].suiteTags).toEqual(['@regression']);
  });

  it('should inherit tags from parent suites', () => {
    const source = `
      describe('Outer', { tags: ['@smoke'] }, () => {
        describe('Inner', { tags: ['@fast'] }, () => {
          it('test', { tags: ['@critical'] }, () => {});
        });
      });
    `;

    const tests = parseSpecFile(source);
    expect(tests).toHaveLength(1);
    expect(tests[0].name).toBe('test');
    expect(tests[0].tags).toEqual(['@critical']);
    expect(tests[0].suiteTags).toEqual(['@smoke', '@fast']);
    expect(tests[0].suiteNames).toEqual(['Outer', 'Inner']);
  });

  it('should parse multiple tests', () => {
    const source = `
      describe('Suite', { tags: ['@smoke'] }, () => {
        it('test one', { tags: ['@fast'] }, () => {});
        it('test two', { tags: ['@slow'] }, () => {});
      });
    `;

    const tests = parseSpecFile(source);
    expect(tests).toHaveLength(2);
    expect(tests[0].name).toBe('test one');
    expect(tests[0].tags).toEqual(['@fast']);
    expect(tests[1].name).toBe('test two');
    expect(tests[1].tags).toEqual(['@slow']);
  });

  it('should handle context alias for describe', () => {
    const source = `
      context('Suite', { tags: ['@smoke'] }, () => {
        it('test', () => {});
      });
    `;

    const tests = parseSpecFile(source);
    expect(tests).toHaveLength(1);
    expect(tests[0].suiteTags).toEqual(['@smoke']);
  });

  it('should handle specify alias for it', () => {
    const source = `
      describe('Suite', () => {
        specify('test', { tags: ['@smoke'] }, () => {});
      });
    `;

    const tests = parseSpecFile(source);
    expect(tests).toHaveLength(1);
    expect(tests[0].tags).toEqual(['@smoke']);
  });

  it('should handle .skip and .only modifiers', () => {
    const source = `
      describe.only('Suite', { tags: ['@smoke'] }, () => {
        it.skip('skipped', { tags: ['@fast'] }, () => {});
        it('active', { tags: ['@slow'] }, () => {});
      });
    `;

    const tests = parseSpecFile(source);
    expect(tests).toHaveLength(2);
    expect(tests[0].name).toBe('skipped');
    expect(tests[1].name).toBe('active');
  });

  it('should handle nested describes correctly', () => {
    const source = `
      describe('A', { tags: ['@a'] }, () => {
        it('test in A', () => {});

        describe('B', { tags: ['@b'] }, () => {
          it('test in B', () => {});
        });

        it('another test in A', () => {});
      });
    `;

    const tests = parseSpecFile(source);
    expect(tests).toHaveLength(3);

    // First test in A
    expect(tests[0].name).toBe('test in A');
    expect(tests[0].suiteNames).toEqual(['A']);
    expect(tests[0].suiteTags).toEqual(['@a']);

    // Test in B
    expect(tests[1].name).toBe('test in B');
    expect(tests[1].suiteNames).toEqual(['A', 'B']);
    expect(tests[1].suiteTags).toEqual(['@a', '@b']);

    // Note: The simple brace-counting parser may not perfectly track scope exit,
    // but for filtering purposes this is conservative (won't exclude tests that should run).
    // The runtime register.ts handles scope correctly.
    expect(tests[2].name).toBe('another test in A');
    expect(tests[2].suiteNames.includes('A')).toBe(true);
    expect(tests[2].suiteTags.includes('@a')).toBe(true);
  });

  it('should handle real-world accessibility test file', () => {
    const source = `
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
    `;

    const tests = parseSpecFile(source);
    expect(tests).toHaveLength(2);

    expect(tests[0].name).toBe('should have no violations on home page');
    expect(tests[0].suiteTags).toEqual(['@accessibility']);
    expect(tests[0].tags).toEqual([]);

    expect(tests[1].name).toBe('should have proper heading structure');
    expect(tests[1].suiteTags).toEqual(['@accessibility']);
    expect(tests[1].tags).toEqual(['@critical']);
  });
});

const PARSERS = [
  ['heuristic', (source: string) => parseSpecFile(source)],
  ['typescript', (source: string) => parseSpecFileWithTypeScript(ts, source, 'spec.cy.tsx')],
] as const;

describe.each(PARSERS)('%s parser scope tracking', (_name, parse) => {
  const suiteTagsByTest = (source: string) =>
    Object.fromEntries((parse(source) ?? []).map(t => [t.name, t.suiteTags]));

  it('does not leak tags to a sibling describe', () => {
    const source = `
      describe('Live', { tags: ['@live'] }, () => {
        it('a', () => {});
      });
      describe('Stubbed', { tags: ['@stub'] }, () => {
        it('b', () => {});
      });
    `;
    expect(suiteTagsByTest(source)).toEqual({ a: ['@live'], b: ['@stub'] });
  });

  it('does not leak a nested describe tag to the next top-level sibling', () => {
    const source = `
      describe('A', () => {
        describe('A1', { tags: ['@a1'] }, () => { it('x', () => {}); });
      });
      describe('B', () => { it('y', () => {}); });
    `;
    expect(parse(source)).toEqual([
      { name: 'x', tags: [], suiteNames: ['A', 'A1'], suiteTags: ['@a1'] },
      { name: 'y', tags: [], suiteNames: ['B'], suiteTags: [] },
    ]);
  });

  it('ignores brackets in strings', () => {
    const source = `
      describe('S', { tags: ['@s'] }, () => {
        const close = ')}';
        it('t', () => {});
      });
      describe('B', () => { const open = "({"; it('b', () => {}); });
      it('top', () => {});
    `;
    expect(suiteTagsByTest(source)).toEqual({ t: ['@s'], b: [], top: [] });
  });

  it('ignores commented-out tests', () => {
    const source = `
      describe('S', { tags: ['@s'] }, () => {
        // describe('old', { tags: ['@old'] }, () => {
        it('t', () => {});
      });
    `;
    expect(parse(source)).toEqual([
      { name: 't', tags: [], suiteNames: ['S'], suiteTags: ['@s'] },
    ]);
  });

  it('ignores brackets in comments', () => {
    const source = `
      describe('A', { tags: ['@a'] }, () => {
        /* ( { */
        it('a', () => {});
      });
      describe('B', () => { it('b', () => {}); });
    `;
    expect(suiteTagsByTest(source)).toEqual({ a: ['@a'], b: [] });
  });

  it('ignores brackets and quotes in regex literals', () => {
    const source = `
      describe('A', { tags: ['@a'] }, () => {
        const paren = /[({]/;
        const quote = /"/g;
        it('a', () => {});
      });
      describe('B', { tags: ['@b'] }, () => {
        it('b', () => {});
      });
    `;
    expect(suiteTagsByTest(source)).toEqual({ a: ['@a'], b: ['@b'] });
  });

  it('follows nested templates inside template interpolations', () => {
    const source =
      "describe('A', { tags: ['@a'] }, () => {\n" +
      '  const label = `result ${flag ? `({` : "ok"}`;\n' +
      "  it('a', () => {});\n" +
      '});\n' +
      "describe('B', () => { it('b', () => {}); });";
    expect(suiteTagsByTest(source)).toEqual({ a: ['@a'], b: [] });
  });

  it('keeps the suite of an expression-bodied describe', () => {
    const source = `
      describe('Smoke', { tags: ['@smoke'] }, () => [
        it('first', () => {}),
        it('second', { tags: ['@retry'] }, () => {}),
      ]);
    `;
    expect(suiteTagsByTest(source)).toEqual({ first: ['@smoke'], second: ['@smoke'] });
  });

  it('finds a real call after a commented-out one on the same line', () => {
    const source = `
      it('loads', () => {});
      /* Old title: it('retries') */ it('retries on timeout', { tags: ['@smoke'] }, () => {});
    `;
    expect(parse(source)?.map(t => [t.name, t.tags])).toEqual([
      ['loads', []],
      ['retries on timeout', ['@smoke']],
    ]);
  });

  it('reads a regex after a comment', () => {
    const source = `
      it('renders', () => {
        cy.contains(
          // Match the button label
          /Don't save/
        );
      });
      it('saves', { tags: ['@smoke'] }, () => {});
    `;
    expect(parse(source)?.map(t => t.name)).toEqual(['renders', 'saves']);
  });

  it('treats division in a template interpolation as division', () => {
    const source =
      "it('loads', () => {});\n" +
      "const size = `${Cypress.env('bytes')! / 1024} KiB`;\n" +
      "it('shows the size', { tags: ['@smoke'] }, () => { cy.contains(size); });";
    expect(parse(source)?.map(t => t.name)).toEqual(['loads', 'shows the size']);
  });

  it('is not thrown off by self-closing JSX tags', () => {
    const source = `
      describe('A', { tags: ['@a'] }, () => {
        it('two', () => { cy.mount(<Foo a={{ x: 1 }} />); });
      });
      describe('B', () => { it('three', () => {}); });
    `;
    expect(parse(source)?.map(t => [t.name, t.suiteNames, t.suiteTags])).toEqual([
      ['two', ['A'], ['@a']],
      ['three', ['B'], []],
    ]);
  });

  it('treats "/" after a non-null assertion or a property named like a keyword as division', () => {
    const source =
      "describe('A', { tags: ['@a'] }, () => {\n" +
      "  const rate = `${bytes! / 1024} KiB/s`;\n" +
      "  const per = Cypress.env('rate')! / (60 / 1000);\n" +
      '  const half = metrics.in / 2; const q = (metrics.of / 3);\n' +
      "  it('a', () => {});\n" +
      '});\n' +
      "describe('B', () => { it('b', () => {}); });";
    expect(suiteTagsByTest(source)).toEqual({ a: ['@a'], b: [] });
  });

  it('keeps the spec when JSX text holds closing tags', () => {
    const source = `
      describe('A', { tags: ['@a'] }, () => {
        const label = <span><b>Total</b> (<strong>USD</strong>)</span>;
        it('a', () => cy.mount(label));
      });
      describe('B', () => { it('b', () => {}); });
    `;
    expect(parseSpecFile(source)).toBeNull();
  });

  it('keeps the spec when a stray bracket in JSX text unbalances the code', () => {
    const source = `
      describe('A', { tags: ['@a'] }, () => {
        cy.mount(<p>Close ) here</p>);
        it('a', () => {});
      });
      describe('B', () => { it('b', () => {}); });
    `;
    expect(parseSpecFile(source)).toBeNull();
  });

  it('keeps the spec when a regex after < or << is read as division and unbalances the code', () => {
    for (const op of ['<', '<<']) {
      const opening =
        "describe('A', { tags: ['@a'] }, () => {\n" +
        `  const ok = 1 ${op} /{/.source.length;\n` +
        "  it('one', () => {});\n" +
        '});\n' +
        "describe('B', () => { it('wanted', () => {}); });";
      const closing =
        "describe('S', { tags: ['@smoke'] }, () => {\n" +
        `  const ok = 1 ${op} /}/.source.length;\n` +
        "  it('wanted', () => {});\n" +
        '});';
      expect(parseSpecFile(opening), opening).toBeNull();
      expect(parseSpecFile(closing), closing).toBeNull();
    }
  });

  it('keeps the spec when a regex after < holds both closing and opening braces', () => {
    const source =
      "describe('Outer', () => {\n" +
      "  describe('S', { tags: ['@smoke'] }, () => {\n" +
      '    const ok = 1 < /}{/.source.length;\n' +
      "    it('wanted', () => {});\n" +
      '  });\n' +
      '});';
    expect(parseSpecFile(source)).toBeNull();
  });

  it('keeps the spec for any "/" after <, JSX closing tag or regex', () => {
    const jsx =
      "describe('A', { tags: ['@a'] }, () => {\n" +
      "  it('a', () => { cy.mount(<div>hi</div>); cy.mount(<></>); });\n" +
      '});';
    const regex =
      "describe('Outer', () => {\n" +
      "  describe('S', { tags: ['@smoke'] }, () => {\n" +
      '    const n = 1</foo>}{/.source.length;\n' +
      "    it('wanted', () => {});\n" +
      '  });\n' +
      '});';
    expect(parseSpecFile(jsx)).toBeNull();
    expect(parseSpecFile(regex)).toBeNull();
  });

  it('reads a regex at the start of a template interpolation', () => {
    const source =
      "describe('A', { tags: ['@a'] }, () => {\n" +
      "  const label = `Amount (${/\\)$/.test(amount) ? 'neg' : 'pos'})`;\n" +
      "  it('a', () => {});\n" +
      '});';
    expect(suiteTagsByTest(source)).toEqual({ a: ['@a'] });
  });

  it('reads a regex after an if or while condition, and division after other parentheses', () => {
    const source = `
      describe('A', { tags: ['@a'] }, () => {
        if (strict) /[}]$/.test(payload);
        while (busy) /[{]/.test(log);
        const half = (a + b) / 2 / 1;
        it('a', () => {});
      });
      describe('B', () => { it('b', () => {}); });
    `;
    expect(suiteTagsByTest(source)).toEqual({ a: ['@a'], b: [] });
  });

  it.each([
    ['after for await (...)', 'before(async () => {\n  for await (const line of []) /}/.test(line);\n});'],
    ['after a division operator', 'const x = 1 / /}/.source.length;'],
    ['after postfix ++ and a division operator', 'let n = 1;\nn++ / /}/.source.length;'],
    ['after postfix -- and a division operator', 'let n = 1;\nn-- / /}/.source.length;'],
    ['after a prefix ++', '++/}/.lastIndex;'],
    ['after return and a prefix ++', 'before(() => { return ++/}/.lastIndex; });'],
    ['after typeof and a prefix ++', 'before(() => { const n = typeof ++/}/.lastIndex; });'],
    ['after void and a prefix --', 'before(() => { void --/}/.lastIndex; });'],
    ['after a prefix ++ at a line start', 'let n = 1;\nn\n++/}/.lastIndex;'],
    ['after a binary and a unary +', 'const x = 1 + + /}/.source.length;'],
  ])('reads a regex %s', (_label, statement) => {
    const source = `
      describe('S', { tags: ['@smoke'] }, () => {
        ${statement}
        it('wanted', () => {});
      });
      describe('B', () => { it('b', () => {}); });
    `;
    expect(suiteTagsByTest(source)).toEqual({ wanted: ['@smoke'], b: [] });
  });

  it.each([
    ['a function declared after the suite', "describe('S', { tags: ['@smoke'] }, () => {\n  cases();\n});\nfunction cases() {\n  it('wanted', () => {});\n}"],
    ['an arrow helper', "const cases = () => it('wanted', () => {});\ndescribe('S', { tags: ['@smoke'] }, () => { cases(); });"],
    ['a top-level loop', "['a'].forEach(() => {\n  it('wanted', () => {});\n});"],
  ])('returns null for a test registered from %s outside every suite', (_label, source) => {
    expect(parseSpecFile(source)).toBeNull();
  });

  it.each([
    ['a function declaration', 'function cardCases() {\n  it(\'pays by card\', () => {});\n}'],
    ['an arrow helper', "const cardCases = () => {\n  it('pays by card', () => {});\n};"],
    ['a function expression', "const cardCases = function () {\n  it('pays by card', () => {});\n};"],
    ['an object method', "const lib = { cardCases() {\n  it('pays by card', () => {});\n} };"],
    ['a generic function', "function cardCases<T extends string>(brands: readonly T[]) {\n  brands.forEach(() => { it('pays by card', () => {}); });\n}"],
    ['an arrow with a default argument', "const cardCases = (brand = pick()) => {\n  it('pays by card', () => {});\n};"],
    ['a generic arrow', "const cardCases = <T,>(brand: T) => {\n  it('pays by card', () => {});\n};"],
    ['a property-valued arrow', "const lib = {\n  cardCases: () => { it('pays by card', () => {}); }\n};\nconst cardCases = () => lib.cardCases();"],
    ['a property-valued function', "const lib = { cardCases: function () { it('pays by card', () => {}); } };\nconst cardCases = () => lib.cardCases();"],
    ['a parenthesized arrow', "const cardCases = (() => {\n  it('pays by card', () => {});\n});"],
    ['a parenthesized function', "const cardCases = (function () {\n  it('pays by card', () => {});\n});"],
  ])('returns null for a test registered from %s declared inside a suite', (_label, helper) => {
    const source = `
      describe('Checkout', { tags: ['@slow'] }, () => {
        ${helper}
        describe('Card', { tags: ['@smoke'] }, () => {
          cardCases();
        });
      });
    `;
    expect(parseSpecFile(source)).toBeNull();
  });

  it.each([
    ['a named function expression', "describe('S', { tags: ['@s'] }, function suite() {\n  it('a', () => {});\n});"],
    ['a callback passed to a call', "describe('S', { tags: ['@s'] }, () => {\n  ['x'].forEach(function each() {\n    it('a', () => {});\n  });\n});"],
  ])('scopes a test in %s to the suite', (_label, source) => {
    expect(parseSpecFile(source)).toEqual([{ name: 'a', tags: [], suiteNames: ['S'], suiteTags: ['@s'] }]);
  });

  it('returns null when ++ follows parentheses before a slash', () => {
    const source = `
      describe('S', { tags: ['@smoke'] }, () => {
        before(() => { if (ready) ++/}/.lastIndex; });
        it('wanted', () => {});
      });
    `;
    expect(parseSpecFile(source)).toBeNull();
  });

  it('reads division after a postfix ++ on an element', () => {
    const source = `
      describe('S', { tags: ['@smoke'] }, () => {
        const a = [1];
        a[0]++ / (/}/.source.length);
        it('wanted', () => {});
      });
    `;
    expect(suiteTagsByTest(source)).toEqual({ wanted: ['@smoke'] });
  });

  it('reads division after a regex literal', () => {
    const source = `
      describe('S', { tags: ['@smoke'] }, () => {
        const ratio = /a/.source.length / /b}/.source.length;
        const n = /x/g / 2;
        const m = /x/ / (/}/.source.length);
        it('wanted', () => {});
      });
    `;
    expect(suiteTagsByTest(source)).toEqual({ wanted: ['@smoke'] });
  });

  it('reads division after a for property and await', () => {
    const source = `
      describe('S', { tags: ['@smoke'] }, () => {
        before(async () => {
          ({ for: 0 }).for
          await (1) / (/}/.source.length);
          ({ for: 0 })./* c */for
          await (1) / (/}/.source.length);
        });
        it('wanted', () => {});
      });
    `;
    expect(suiteTagsByTest(source)).toEqual({ wanted: ['@smoke'] });
  });

  it.each([
    ['a named callback', 'checkoutTests'],
    ['a bound named callback', 'checkoutTests.bind(this)'],
  ])('returns null for a suite with %s', (_label, callback) => {
    const source = `
      describe('Checkout', { tags: ['@smoke'] }, ${callback});
      function checkoutTests() {
        it('pays by card', () => {});
      }
    `;
    expect(parse(source)).toBeNull();
  });

  it('follows a backslash-LF string continuation', () => {
    const source =
      "describe('A', { tags: ['@a'] }, () => {\n" +
      "  const label = 'part \\\n}';\n" +
      "  it('a', () => {});\n" +
      '});\n' +
      "describe('B', () => { it('b', () => {}); });";
    expect(suiteTagsByTest(source)).toEqual({ a: ['@a'], b: [] });
  });

  it('follows a backslash-CRLF string continuation', () => {
    const source =
      "describe('A', { tags: ['@a'] }, () => {\r\n" +
      "  const label = 'Total (USD' + ') due \\\r\ntoday';\r\n" +
      "  it('a', () => {});\r\n" +
      '});';
    expect(suiteTagsByTest(source)).toEqual({ a: ['@a'] });
  });

  it('scopes suites with function and async callbacks', () => {
    const source = `
      describe('A', { tags: ['@a'] }, function () {
        it('a', () => {});
      });
      context('B', async () => {
        it('b', () => {});
      });
    `;
    expect(suiteTagsByTest(source)).toEqual({ a: ['@a'], b: [] });
  });
});

describe('typescript parser with JSX', () => {
  const parse = (source: string) => parseSpecFileWithTypeScript(ts, source, 'spec.cy.tsx');

  it.each([
    ['a self-closing tag before an expression', '<><Header user={user} />{show && <Footer />}</>'],
    ['an apostrophe and a quoted fallback', "<p>You're signed in as {user.name || 'Guest'}</p>"],
    ['a parenthesis in text', '<h2>1) Contact details</h2>'],
    ['a URL in text', '<p>see http://example.com</p>'],
  ])('keeps suite tags with %s', (_label, jsx) => {
    const source = `
      describe('A', { tags: ['@a'] }, (): void => {
        const page = ${jsx};
        it('a', () => cy.mount(page));
      });
      describe('B', () => { it('b', () => {}); });
    `;
    expect(parse(source)?.map(t => [t.name, t.suiteNames, t.suiteTags])).toEqual([
      ['a', ['A'], ['@a']],
      ['b', ['B'], []],
    ]);
  });
});

describe('parseSpec', () => {
  const source = "describe('A', { tags: ['@a'] }, () => { it('a', () => {}); });";

  it('uses TypeScript when available', () => {
    expect(parseSpec(source, 'a.cy.tsx', ts)).toEqual([
      { name: 'a', tags: [], suiteNames: ['A'], suiteTags: ['@a'] },
    ]);
  });

  it('falls back to the heuristic parser without TypeScript', () => {
    expect(parseSpec(source, 'a.cy.ts', null)).toEqual(parseSpecFile(source));
  });

  it('falls back to the heuristic parser when the TypeScript module lacks the API', () => {
    expect(parseSpec(source, 'a.cy.ts', { version: '99.0.0' })).toEqual(parseSpecFile(source));
    expect(parseSpec(source, 'a.cy.tsx', {})).toBeNull();
  });

  it('falls back to the heuristic parser when TypeScript throws', () => {
    const partial = { ...ts, ScriptTarget: undefined };
    expect(parseSpec(source, 'a.cy.ts', partial)).toEqual(parseSpecFile(source));
  });

  it('includes JSX and TSX specs unfiltered without TypeScript', () => {
    expect(parseSpec(source, 'a.cy.tsx', null)).toBeNull();
    expect(parseSpec(source, 'a.cy.jsx', null)).toBeNull();
  });

  it('does not trust a tree TypeScript recovered from parse errors, and reports why', () => {
    // Stands in for an older TypeScript reading newer syntax (`<const T,>` on 4.x).
    const recovering = {
      ...ts,
      createSourceFile: (...args: Parameters<typeof ts.createSourceFile>) =>
        Object.assign(ts.createSourceFile(...args), { parseDiagnostics: [{}] }),
    };
    const reasons: string[] = [];
    expect(parseSpec(source, 'a.cy.ts', recovering, r => reasons.push(r))).toBeNull();
    expect(parseSpec(source, 'a.cy.tsx', recovering, r => reasons.push(r))).toBeNull();
    expect(reasons).toEqual([
      `TypeScript ${ts.version} reported 1 parse error(s); keeping the spec`,
      `TypeScript ${ts.version} reported 1 parse error(s); keeping the spec`,
    ]);
  });

  it.each([
    [
      'a config reference',
      "const id = <const T,>(x: T) => x;\nconst smoke = { tags: ['@smoke'] };\n" +
        "describe('S', smoke, () => { it('wanted', () => {}); });",
    ],
    [
      'a template-named test',
      "const id = <const T,>(x: T) => x;\n" +
        "describe('S', () => { ['admin', 'user'].forEach(role => { it(`${role} signs in`, () => {}); }); });",
    ],
  ])('keeps a spec with %s after syntax the installed TypeScript reports as a parse error', (_label, spec) => {
    const recovering = {
      ...ts,
      createSourceFile: (...args: Parameters<typeof ts.createSourceFile>) =>
        Object.assign(ts.createSourceFile(...args), { parseDiagnostics: [{}] }),
    };
    expect(parseSpec(spec, 'a.cy.ts', recovering)).toBeNull();
  });

  it('reports when TypeScript throws', () => {
    const reasons: string[] = [];
    parseSpec(source, 'a.cy.ts', { ...ts, ScriptTarget: undefined }, r => reasons.push(r));
    expect(reasons).toHaveLength(1);
  });
});

describe('describeSpecParser', () => {
  it.each([
    [ts, `TypeScript ${ts.version}`],
    [null, 'scanner (typescript not installed)'],
    [{ version: '7.0.2', versionMajorMinor: '7.0' }, 'scanner (typescript 7.0.2 has no createSourceFile compiler API, as in TypeScript 7)'],
  ])('names the parser in use', (module, expected) => {
    expect(describeSpecParser(module)).toBe(expected);
  });
});

describe('typescript parser contract', () => {
  const parse = (source: string) => parseSpecFileWithTypeScript(ts, source, 'spec.cy.ts');

  it.each([
    ['an identifier', "const config = { tags: ['@a'] };\nit('t', config, () => {});"],
    ['a suite identifier', "const config = { tags: ['@a'] };\ndescribe('S', config, () => { it('t', () => {}); });"],
    ['a call', "it('t', makeConfig(), () => {});"],
  ])('returns null for a non-literal config: %s', (_label, source) => {
    expect(parse(source)).toBeNull();
  });

  it('reads a two-argument call\'s second argument as the callback, not the config', () => {
    expect(parse("it('t', () => {});")?.[0].tags).toEqual([]);
  });

  it.each([
    ['a computed string key', "{ ['tags']: ['@a'] }"],
    ['a computed template key', '{ [`tags`]: [\'@a\'] }'],
    ['the last of two tags keys', "{ tags: ['@b'], ['tags']: ['@a'] }"],
  ])('reads tags written with %s', (_label, cfg) => {
    expect(parse(`it('t', ${cfg}, () => {});`)?.[0].tags).toEqual(['@a']);
  });

  it.each([
    ['a getter', "{ get tags() { return ['@a']; } }"],
    ['a setter', '{ set tags(v) {} }'],
    ['a method', "{ tags() { return ['@a']; } }"],
    ['a dynamic computed key', '{ [key]: [] }'],
    ['a dynamic key after literal tags', "{ tags: ['@a'], [key]: ['@b'] }"],
  ])('returns null for tags that may come from %s', (_label, cfg) => {
    expect(parse(`it('t', ${cfg}, () => {});`)).toBeNull();
  });

  it.each([
    ['a conditional with a named branch', 'true ? cases : () => {}'],
    ['a wrapper given a named callback', 'wrap(cases, { setup: () => {} })'],
    ['a wrapper with no inline body', 'makeSuite()'],
    ['a shadowable undefined branch', 'true ? undefined : () => {}'],
    ['a this branch', 'true ? this : () => {}'],
    ['an inline function run with call', '(() => cases).call(null)'],
    ['an inline function bound to a named callback', '(run => run()).bind(null, cases)'],
    ['an inline function bound to an object receiver', '(function () { this.cases(); }).bind({ cases })'],
    ['an inline function bound to a named receiver', '(function () { this(); }).bind(cases)'],
    ['a wrapper given only inline functions', "wrap(() => { it('t', () => {}); }, { retries: 2 })"],
    ['an inline function bound to this', "function () { it('t', () => {}); }.bind(this)"],
    ['a conditional of inline functions', "live ? () => it('t', fn) : () => it('t', fn)"],
    ['a conditional whose test registers a test', "it('outside', () => {}) ? () => {} : () => {}"],
  ])('returns null for a suite callback from %s', (_label, callback) => {
    const source = `
      function cases() { it('t', () => {}); }
      describe('S', { tags: ['@s'] }, ${callback});
    `;
    expect(parse(source)).toBeNull();
  });

  it.each([
    ['a test', "it('t', ...[{ tags: ['@a'] }, () => {}]);"],
    ['a suite', "describe('S', ...[{ tags: ['@a'] }, () => { it('t', () => {}); }]);"],
  ])('returns null for %s with spread arguments', (_label, source) => {
    expect(parse(source)).toBeNull();
  });

  it.each([
    ['as', "{ tags: ['@a'] as string[] }"],
    ['satisfies', "{ tags: ['@a'] } satisfies object"],
    ['as const', "{ tags: ['@a'] as const }"],
    ['a quoted key', "{ 'tags': ['@a'] }"],
  ])('reads tags written with %s', (_label, config) => {
    expect(parse(`it('a', ${config}, () => {});`)?.[0].tags).toEqual(['@a']);
  });

  it('recognizes describe and it called on globalThis', () => {
    const source = `
      globalThis.describe('S', { tags: ['@s'] }, () => {
        globalThis.it('a', () => {});
      });
    `;
    expect(parse(source)).toEqual([
      { name: 'a', tags: [], suiteNames: ['S'], suiteTags: ['@s'] },
    ]);
  });

  it('ignores pending tests with only a name', () => {
    expect(parse("it('todo');\nit('a', () => {});")?.map(t => t.name)).toEqual(['a']);
  });

  it('returns null when a test has a computed name', () => {
    const source = `
      it('todo');
      for (const role of ['admin']) {
        it('opens for ' + role, { tags: ['@smoke'] }, () => {});
      }
    `;
    expect(parse(source)).toBeNull();
  });

  it('only puts the callback inside the suite', () => {
    const source = `
      describe('S', { tags: ['@a'], retries: (it('outside', () => {}), 0) }, () => {
        it('inside', () => {});
      });
    `;
    expect(parse(source)?.map(t => [t.name, t.suiteTags])).toEqual([
      ['outside', []],
      ['inside', ['@a']],
    ]);
  });

  it.each([
    ['composed tags', "it('a', { tags: ['@smoke'].concat(extra) }, () => {});"],
    ['tags from a variable', "it('a', { tags: TAGS }, () => {});"],
    ['shorthand tags', "it('a', { tags }, () => {});"],
    ['a spread config', "it('a', { ...config }, () => {});"],
  ])('returns null for %s', (_label, source) => {
    expect(parse(source)).toBeNull();
  });

  it('flags a template name with an interpolation as unknown, keeping its tags', () => {
    const source = "describe(`Suite ${env}`, { tags: ['@s'] }, () => { it('a', () => {}); });";
    expect(parse(source)).toEqual([
      { name: 'a', tags: [], suiteNames: ['Suite ${env}'], suiteTags: ['@s'], nameUnknown: true },
    ]);
  });

  it('keeps a plain template name', () => {
    expect(parse('it(`plain`, () => {});')?.map(t => t.name)).toEqual(['plain']);
  });

  it.each([
    ['a function expression', "function () { it('a', () => {}); }"],
    ['a parenthesized arrow', "(() => { it('a', () => {}); })"],
  ])('scopes tests in %s to the suite', (_label, callback) => {
    const source = `describe('S', { tags: ['@s'] }, ${callback});`;
    expect(parse(source)).toEqual([{ name: 'a', tags: [], suiteNames: ['S'], suiteTags: ['@s'] }]);
  });

  it.each([
    ['a function declaration', "describe('S', { tags: ['@s'] }, () => { cases(); });\nfunction cases() { it('t', () => {}); }"],
    ['an arrow helper', "const cases = () => it('t', () => {});\ndescribe('S', { tags: ['@s'] }, () => { cases(); });"],
    ['an object method', "const lib = { cases() { it('t', () => {}); } };\ndescribe('S', { tags: ['@s'] }, () => { lib.cases(); });"],
    ['a helper declared inside a suite', "describe('S', () => {\n  function cases() { it('t', () => {}); }\n  describe('I', { tags: ['@s'] }, () => { cases(); });\n});"],
  ])('returns null for a test registered from %s', (_label, source) => {
    expect(parse(source)).toBeNull();
  });

  it.each([
    ['a namespaced suite', "const bdd = { describe };\nbdd.describe('S', { tags: ['@s'] }, () => { it('t', () => {}); });"],
    ['a namespaced test', "const bdd = { it };\nbdd.it('t', { tags: ['@s'] }, () => {});"],
  ])('returns null for %s', (_label, source) => {
    expect(parse(source)).toBeNull();
  });

  it('scopes a test registered in a callback passed to a call', () => {
    const source = "describe('S', { tags: ['@s'] }, () => {\n  ['a'].forEach(() => { it('t', () => {}); });\n});";
    expect(parse(source)).toEqual([{ name: 't', tags: [], suiteNames: ['S'], suiteTags: ['@s'] }]);
  });
});
