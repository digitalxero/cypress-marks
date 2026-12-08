# cypress-marks

[![CI](https://github.com/digitalxero/cypress-marks/actions/workflows/ci.yml/badge.svg)](https://github.com/digitalxero/cypress-marks/actions/workflows/ci.yml)
[![npm version](https://badge.fury.io/js/cypress-marks.svg)](https://www.npmjs.com/package/cypress-marks)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

A Cypress plugin that filters tests using pytest-style expression parsing, providing `--env tags` (like pytest `-m`) and `--env tests` (like pytest `-k`) options with full boolean expression support.

## Features

- **Tag filtering**: `--env tags='@smoke and not @slow'`
- **Test name filtering**: `--env tests='login or logout'`
- **Path filtering**: `--env spec='file.cy.ts::Suite::test'` (pytest-style)
- **Boolean expressions**: Full support for `and`, `or`, `not`, and parentheses
- **Hierarchical tags**: Tags inherit through describe blocks
- **Underscore mapping**: `test_login` matches "test login" in test names
- **TypeScript support**: Full type definitions included

## Installation

```bash
npm install cypress-marks --save-dev
```

## Setup

### 1. Register in support file

Add to your `cypress/support/e2e.ts`:

```typescript
import { register } from "cypress-marks";

register();
```

### 2. Configure plugin

On Cypress 15.10+ and 16, configure the plugin to keep existing `--env` filter commands working. It copies cypress-marks settings into `config.expose` for the browser. On older Cypress versions, the plugin is optional unless you use spec pre-filtering or path selection.

Add to your `cypress.config.ts`:

```typescript
import { defineConfig } from 'cypress';
import { plugin } from 'cypress-marks/plugin';

export default defineConfig({
  e2e: {
    // IMPORTANT: Must be async and await the plugin!
    async setupNodeEvents(on, config) {
      ...
      config = await plugin(on, config);

      return config
    },
  },
});
```

**Common mistakes:**

```typescript
// WRONG - not async, not awaiting
setupNodeEvents(on, config) {
  return plugin(on, config);  // Returns Promise, not config!
}

// WRONG - not returning the config
setupNodeEvents(on, config) {
  plugin(on, config);  // Config modifications are lost!
}
```

### Cypress 16 compatibility

The browser reads `Cypress.expose()` when available, falling back to `Cypress.env()` only on older Cypress versions. Cypress 16 removed `Cypress.env()`.

The plugin reads each setting from `config.expose` first, then `config.env`. Existing commands such as `--env tags='@protect and not (@sso or @slow)'` keep working when the plugin is configured. Only `spec`, `tags`, `tests`, `marksFilterSpecs`, `marksOmitFiltered`, and `marksDebug` are copied; unrelated environment values are not copied into `expose`. Generated path filters are also exposed. These settings are mirrored into `config.env` for older Cypress versions.

On Cypress 15.10+, you can also set public filters directly:

```bash
npx cypress run --expose tags='@smoke',tests='login',marksOmitFiltered=true
```

Or use `expose: { tags: '@smoke', tests: 'login' }` in `cypress.config.ts`. For tag/name filtering without the Node plugin, supply the settings through `expose` directly.

## Usage

### Tag Filtering

Tags must start with `@` prefix:

```typescript
describe("User Authentication", { tags: ["@smoke"] }, () => {
  it("should login successfully", { tags: ["@critical"] }, () => {
    // Test implementation
  });

  it("should handle invalid credentials", { tags: ["@negative"] }, () => {
    // Test implementation
  });
});
```

Run with tag filters:

```bash
# Run only smoke tests
npx cypress run --env tags='@smoke'

# Run smoke tests except slow ones
npx cypress run --env tags='@smoke and not @slow'

# Run smoke or regression tests
npx cypress run --env tags='@smoke or @regression'

# Complex expressions with parentheses
npx cypress run --env tags='(@smoke or @regression) and not @flaky'
```

### Test Name Filtering

Filter by test name (case-insensitive substring match):

```bash
# Run tests containing "login"
npx cypress run --env tests='login'

# Run tests containing "login" or "logout"
npx cypress run --env tests='login or logout'

# Exclude tests containing "slow"
npx cypress run --env tests='not slow'
```

#### Underscore-to-Space Mapping

Underscores in expressions match spaces in test names:

```bash
# Matches "user authentication" in test names
npx cypress run --env tests='user_authentication'
```

To match literal underscores, escape them:

```bash
# Matches "user_auth" literally
npx cypress run --env tests='user\_auth'
```

### Path Filtering (Pytest-Style)

Select specific tests using pytest-style `::` separated paths:

```bash
# Run all tests in a specific file
npx cypress run --env spec='login.cy.ts'

# Run all tests in a specific suite
npx cypress run --env spec='login.cy.ts::User Authentication'

# Run a specific test
npx cypress run --env spec='login.cy.ts::User Authentication::should login successfully'

# Nested suite hierarchy
npx cypress run --env spec='login.cy.ts::Auth::Login::validates credentials'

# Use glob patterns for files
npx cypress run --env spec='**/auth/*.cy.ts::smoke'

# Multiple files/tests (OR logic)
npx cypress run --env spec='login.cy.ts::login,logout.cy.ts::logout'
```

#### Path Syntax

| Pattern                          | Description                                                   |
| -------------------------------- | ------------------------------------------------------------- |
| `file.cy.ts`                     | Run all tests in the file                                     |
| `file.cy.ts::Suite`              | Run all tests in the suite (case-insensitive substring match) |
| `file.cy.ts::Suite::test`        | Run specific test (case-insensitive substring match)          |
| `file.cy.ts::Outer::Inner::test` | Nested suite path                                             |
| `**/*.cy.ts::Suite`              | Glob pattern with suite filter                                |

**Key behaviors:**

- File path component uses glob matching (supports `*` and `**`)
- Suite/test names use case-insensitive substring matching
- Literal spaces are supported directly in names
- Multiple specs separated by commas use OR logic

### Combined Filtering

Use both tag and name filters together:

```bash
npx cypress run --env tags='@smoke',tests='login'
```

Combine path filtering with tag filtering:

```bash
# Run smoke tests in auth files
npx cypress run --env spec='**/auth/*.cy.ts',tags='@smoke'
```

All specified conditions must match for a test to run (AND logic between filter types).

### Filter Mode

By default, filtered tests appear as "skipped" in the Cypress reporter. To omit them entirely:

```bash
npx cypress run --env tags='@smoke',marksOmitFiltered=true
```

## Expression Syntax

### Operators

| Operator | Description | Example                                  |
| -------- | ----------- | ---------------------------------------- |
| `and`    | Logical AND | `@smoke and @fast`                       |
| `or`     | Logical OR  | `@smoke or @regression`                  |
| `not`    | Logical NOT | `not @slow`                              |
| `()`     | Grouping    | `(@smoke or @regression) and not @flaky` |

### Precedence

From highest to lowest:

1. `not` (unary)
2. `and` (binary, left-associative)
3. `or` (binary, left-associative)

### Examples

```bash
# Simple tag
--env tags='@smoke'

# Negation
--env tags='not @slow'

# AND (both must match)
--env tags='@smoke and @critical'

# OR (either matches)
--env tags='@smoke or @regression'

# Combined with precedence
--env tags='@smoke and @critical or @regression'
# Equivalent to: (@smoke and @critical) or @regression

# Override precedence with parentheses
--env tags='@smoke and (@critical or @regression)'
```

## Environment Variables

| Variable            | Type    | Description                                                             |
| ------------------- | ------- | ----------------------------------------------------------------------- |
| `spec`              | string  | Pytest-style path filter (file::suite::test)                            |
| `tags`              | string  | Tag filter expression                                                   |
| `tests`             | string  | Test name filter expression                                             |
| `marksOmitFiltered` | boolean | Omit filtered tests vs skip (default: false)                            |
| `marksFilterSpecs`  | boolean | Pre-filter spec files (default: false, auto-enabled when `spec` is set) |
| `marksDebug`        | boolean | Enable debug logging (default: false)                                   |

## Tag Requirements

Tags **must** start with the `@` prefix:

```typescript
// Correct
{
  tags: ["@smoke", "@regression"];
}

// Incorrect - will throw TagValidationError
{
  tags: ["smoke", "regression"];
}
```

This requirement applies to:

- Tags defined in test/describe config
- Tag identifiers in filter expressions

## Advanced Usage

### Programmatic Expression Evaluation

```typescript
import { compile, createTagMatcher } from "cypress-marks";

const expr = compile("@smoke and not @slow");
const tags = new Set(["@smoke", "@fast"]);
const matcher = createTagMatcher(tags);

const matches = expr.evaluate(matcher); // true
```

### Custom Matchers

```typescript
import { compile, createNameMatcher } from "cypress-marks";

const expr = compile("login or logout");
const matcher = createNameMatcher("User can login successfully");

const matches = expr.evaluate(matcher); // true
```

## Spec Pre-Filtering

When `marksFilterSpecs=true`, the plugin pre-scans spec files and excludes those with no matching tests. This prevents empty spec runs.

**Required dependency:**

```bash
npm install globby --save-dev
```

**Usage:**

```bash
npx cypress run --env tags='@smoke',marksFilterSpecs=true
```

**How it works:**

1. Parses each spec file to extract test names and tags (including inherited suite tags)
2. Evaluates the filter expression against each test
3. Excludes spec files where no tests would match
4. Updates `config.specPattern` with only the matching specs

**Limitations:**

- Dynamic test generation (tests created at runtime) cannot be detected
- The parser handles standard `describe`/`context`/`it`/`specify` syntax with `{ tags: [] }` config

**Parsers:** when the project has `typescript` installed, specs are parsed with its compiler API (TypeScript 4.0 through 6.x). Otherwise a built-in scanner reads them.

- TypeScript 7 has no JavaScript compiler API (`createSourceFile`), so with TypeScript 7 the scanner is used.
- If TypeScript reports parse errors for a spec, for example syntax newer than the installed version, that spec is always included. The scanner isn't used for it, since it can misread the same spec.
- With `marksDebug=true`, the plugin logs which parser it uses, and each spec TypeScript can't parse with the reason and outcome.
- The two parsers can give different answers for the same spec. Some specs the TypeScript parser keeps can be excluded by the scanner even though they have a matching test, the same as on earlier releases. Examples are a config held in a variable, a tags constant such as `[TAGS.SMOKE]`, a config object nested more than one level deep, and a template-literal test name filtered with `tests`.

**Specs that are always included:** when the parser can't tell which suite a test belongs to, it keeps the spec, and its tests are filtered in the browser instead. That happens for:

- `.cy.jsx` and `.cy.tsx` specs when the scanner is used. JSX text can hold quotes, slashes and stray brackets, so the scanner never pre-filters these.
- A suite callback defined elsewhere (`describe('S', suiteTests)`).
- Tests registered from a helper function (a named function, an arrow or function stored in a variable or object property, or a method), since the helper may run inside any suite.
- Tests registered outside every suite from inside a function, block or loop.
- Source the scanner can't read cheaply, such as a `/` after `)++`, any `/` after `<` (a JSX closing tag and a regex can't be told apart, so `.cy.js` specs with JSX closing tags are always included), or brackets that don't balance once comments, strings and regexes are masked.
- Specs TypeScript reports parse errors for.

When the scanner is used, JSX in a plain `.cy.js` or `.cy.ts` spec still goes through it. When JSX text throws off its bracket count, the balance check keeps the spec.

## Comparison with pytest

| Feature        | pytest                    | cypress-marks                          |
| -------------- | ------------------------- | -------------------------------------- |
| Tag filtering  | `-m 'smoke and not slow'` | `--env tags='@smoke and not @slow'`    |
| Name filtering | `-k 'login or logout'`    | `--env tests='login or logout'`        |
| Path selection | `file.py::Class::test`    | `--env spec='file.cy.ts::Suite::test'` |
| Boolean ops    | `and`, `or`, `not`, `()`  | `and`, `or`, `not`, `()`               |
| Tag prefix     | No requirement            | Must start with `@`                    |

## Contributing

### Development

```bash
# Install dependencies
npm install

# Run tests
npm test

# Run tests with coverage
npm run test:coverage

# Build
npm run build

# Run real Cypress compatibility checks
npm run test:e2e

# Lint
npm run lint

# Type check
npm run typecheck
```

### Release Process

Releases are automated via GitHub Actions using [Conventional Commits](https://www.conventionalcommits.org/) and [svu](https://github.com/caarlos0/svu) for semantic versioning.

**On Pull Request:**

- Builds, tests, lints, and checks browser compatibility across supported Cypress versions
- Runs the release workflow tests on Windows as well as Linux, including fresh-checkout retries
- Publishing runs after merge to `main`

**On Merge to Main:**

- Automatically determines the next version based on commit messages:
  - `fix:` → patch bump (0.0.x)
  - `feat:` → minor bump (0.x.0)
  - `feat!:` or `BREAKING CHANGE:` → major bump (x.0.0)
- Waits for the build, Windows release tests, and the entire Cypress compatibility matrix
- Updates `package.json` and `package-lock.json` in the release workspace and builds the package
- Tags the verified source commit and publishes that version to npm with provenance
- Creates a GitHub Release with notes generated by chglog

The workflow does not push version-bump commits to protected `main`. Git tags and npm identify released versions; the package version in the source checkout is updated only in the publishing workspace. Tagging and publishing happen in the same job, so publishing does not depend on another workflow starting from the tag push.

If publication fails, rerun the failed release job or dispatch the workflow on `main`. A retry reuses the tag on that commit, skips an npm version already published from the same commit, and completes any missing GitHub release. Release jobs are serialized, and a run superseded by a newer `main` commit leaves publishing to the newer verified run.

**Commit Message Examples:**

```bash
# Patch release (0.0.1 → 0.0.2)
git commit -m "fix: handle empty tag expressions correctly"

# Minor release (0.1.0 → 0.2.0)
git commit -m "feat: add support for regex patterns in test filter"

# Major release (1.0.0 → 2.0.0)
git commit -m "feat!: require @ prefix for all tags"
# or
git commit -m "feat: new API

BREAKING CHANGE: removed deprecated compile() options"
```

### npm Trusted Publishing Setup

This project uses [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/) with GitHub Actions OIDC - no npm tokens required.

## License

MIT
