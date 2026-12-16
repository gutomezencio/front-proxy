# TypeScript 7 + oxc tooling (oxlint, oxfmt, Vitest on oxc)

## Context

TypeScript is pinned to `~6.0.3` because `ts-jest` (peer `typescript >=4.3 <7`) can't run with TS 7, and Dependabot ignores `typescript >=7`. TS 7.0.2 is out. The repo also has no linter or formatter. Goal: TS 7 for typecheck/build, Jest → Vitest (Vite 8 transforms TS with oxc, which removes the ts-jest blocker), **oxlint** (with type-aware rules via `oxlint-tsgolint`, which runs on typescript-go and so matches TS 7) and **oxfmt**, all enforced in CI.

Decisions made: test runner → **Vitest**; progress tracker → **committed file `docs/plans/ts7-oxc.md`**, deleted in the last phase.

## How resuming works

This file is the tracker. Tick each box as it's done. Each phase ends with a commit that also ticks its boxes. To resume in a new session: _"Read docs/plans/ts7-oxc.md and continue from the first unchecked step."_ Notes worth keeping (e.g. a re-baselined coverage number, a disabled lint rule and why) go under a `## Notes` heading in that file, not in chat. Work happens on branch `chore/ts7-oxc` off `develop`; PR targets `develop`.

Order rationale: Vitest first, still on TS 6, so test regressions aren't mixed with compiler changes; then TS 7; formatter before linter so lint fixes land on formatted code.

---

## Phase 0 — Setup

- [x] `git switch develop && git pull && git switch -c chore/ts7-oxc`
- [x] Write `docs/plans/ts7-oxc.md` (this checklist); commit

## Phase 1 — Jest → Vitest (still TS 6)

- [x] devDeps: add `vitest`, `@vitest/coverage-v8`, `jsdom`; remove `jest`, `ts-jest`, `@jest/globals`, `@types/jest`, `jest-environment-jsdom` (check current versions via Context7/npm first)
- [x] `vitest.config.ts`: `include: ['test/**/*.test.ts']`, `globals: true`, exclude `dist/`, `mcpb/`; coverage `provider: 'v8'`, `include: ['src/**/*.ts']`, reporters `text` + `lcov`, same thresholds as the `jest.coverageThreshold` block. Remove the `jest` block from `package.json`. Vite resolves `.js` imports to `.ts`, so no `moduleNameMapper` equivalent should be needed
- [x] Scripts: `"test": "vitest run"`, `"test:coverage": "vitest run --coverage"` (drop `--experimental-vm-modules`)
- [x] `test/tsconfig.json`: `types: ["node", "vitest/globals"]`; include `../vitest.config.ts` so it's typechecked
- [x] Mechanical swaps across `test/**`: `import { jest } from '@jest/globals'` → `import { vi } from 'vitest'`; `jest.fn/spyOn/mocked/restoreAllMocks/useFakeTimers/useRealTimers/advanceTimersByTime/resetModules` → `vi.*` (~90 call sites, 1:1)
- [x] `test/admin-app.test.ts`: `@jest-environment jsdom` → `@vitest-environment jsdom`
- [x] `test/commands.test.ts`: `jest.unstable_mockModule('../src/mcp.js', …)` + dynamic import → `vi.mock` (hoisted; use `vi.hoisted` for the `startMcpServer` fn)
- [x] `test/entry-points.test.ts`: `child_process` mock + `resetModules` per test → `vi.mock('child_process', …)` (check whether `node:child_process` also needs mocking) with `vi.resetModules()` + re-import per test
- [x] Revisit `test/helpers/fake-mkcert.ts` comment about Jest's sandboxed `process.env` (Vitest doesn't sandbox it; keep marker files, just fix the wording if it mentions Jest)
- [x] `npm test`, `npm run test:coverage`, `npm run typecheck` green. If v8 coverage numbers shift under Vitest, re-baseline thresholds to the new actuals and record old→new in Notes
- [x] Commit

## Phase 2 — TypeScript 7

- [x] Before bumping: `npm run build && cp -r dist /private/tmp/…/dist-ts6` (scratchpad) for an emit diff
- [x] `typescript` → `^7.0.2`. Remove `esModuleInterop` from `tsconfig.json` (deprecated in 6, removed in 7; always on). Fix any other TS7 config errors (`tsc` reports removed options as TS5102)
- [x] `npm run typecheck` (both configs), fix new type errors
- [x] `npm run build`, `diff -r` against the TS 6 dist; review any emit differences. Check `npm run dev` (`tsc --watch`) still works
- [x] `.github/dependabot.yml`: drop the `typescript >=7` ignore and its comment
- [x] `npm test`, `npm run build:mcpb`, `npm pack --dry-run` green
- [x] Commit

## Phase 3 — oxfmt

- [x] Add `oxfmt` devDep; `.oxfmtrc.json` matching current style (no semicolons, single quotes, 2-space indent; pick `printWidth` that minimizes churn — try 100 and 120 and compare `git diff --stat`)
- [x] Ignore: `dist/`, `mcpb/`, `coverage/`, `src/admin/vendor/`, `package-lock.json`. Decide on markdown/YAML (format if the diff is clean; otherwise TS/JS/JSON only) and record the choice in Notes
- [x] Scripts: `"format": "oxfmt"`, `"format:check": "oxfmt --check"`
- [x] Commit config alone, then run `npm run format` and commit the reformat **alone**; add that commit's SHA to `.git-blame-ignore-revs` in a third commit
- [x] `npm run typecheck && npm test` still green (formatting must not change behavior; watch `src/admin/index.html` if included)

## Phase 4 — oxlint (+ type-aware)

- [x] Add `oxlint` and `oxlint-tsgolint` devDeps
- [x] `.oxlintrc.json`: plugins `typescript`, `unicorn`, `oxc`, `import`, `node`, `vitest`; categories `correctness: error`, `suspicious: warn`; `options.typeAware: true`; type-aware rules `typescript/no-floating-promises`, `no-misused-promises`, `await-thenable`, `no-unnecessary-type-assertion` as errors; `ignorePatterns` for `dist`, `mcpb`, `coverage`, `src/admin/vendor`. Override for `test/**` if needed
- [x] Script `"lint": "oxlint"` (and `lint:fix` with `--fix`)
- [x] Run it; fix real findings in small commits. Turn off noisy rules only with a reason recorded in Notes. Promote `suspicious` to `error` once clean
- [x] Watch for real bugs worth flagging separately (floating promises in `server.ts` / `admin-client.ts` / `src/admin/app.ts` are the likely spots)
- [x] `npm test` green; commit

## Phase 5 — CI, docs, wrap-up

- [ ] `.github/workflows/test.yml`: add `npm run format:check` and `npm run lint` before `typecheck`
- [ ] `AGENTS.md`: Commands block (add `lint`, `format`, `format:check`; test commands); rewrite the testing paragraph for Vitest (`vi`, `vi.mock`, `@vitest-environment jsdom`, `vitest.config.ts` thresholds, no `--experimental-vm-modules`); replace "The repo has no linter"; drop "TypeScript is pinned to 6.x because ts-jest…"; mention `.git-blame-ignore-revs`
- [ ] Check `README.md` for any Jest/TS 6 mentions (contributing section)
- [ ] Full run: `npm ci && npm run format:check && npm run lint && npm run typecheck && npm run build && npm run test:coverage && npm run build:mcpb && npm pack --dry-run`
- [ ] Delete `docs/plans/ts7-oxc.md`; commit; push and open PR to `develop` (ask before pushing)

---

## Critical files

`package.json`, `package-lock.json`, `tsconfig.json`, `test/tsconfig.json`, new `vitest.config.ts` / `.oxfmtrc.json` / `.oxlintrc.json` / `.git-blame-ignore-revs`, `test/*.test.ts` (esp. `commands.test.ts`, `entry-points.test.ts`, `admin-app.test.ts`), `.github/workflows/test.yml`, `.github/dependabot.yml`, `AGENTS.md`.

## Verification

Per phase: the green-check step listed in it. End to end (Phase 5): the full command chain above, plus a manual smoke run `npm run start:root` → `front-proxy add test.local:3000`, admin page at `front-proxy.localhost` loads, Ctrl+C cleans `/etc/hosts`. CI on the PR must pass, including Codecov upload of `coverage/lcov.info`.

Keep config/code comments minimal (user preference); explain choices in the PR body instead.

## Notes

- Phase 1 versions: `vitest` / `@vitest/coverage-v8` 5.1.2 (Vite 8.4), `jsdom` 31.3.
- Coverage re-baselined (Jest v8 → Vitest 5 v8 with AST-aware remapping, which counts small callbacks Jest didn't): statements 99.9→99.2, branches 96.7→96.2, functions 100→97.6, lines 99.9→99.8. Newly counted gaps, a candidate follow-up: `hosts-config.ts:135` (socket timeout), `server.ts:196` (signal handler), `admin/app.ts:36,109-110,145,313,383,499` (json catch, timers, early returns).
- `hosts-validation.fuzz.test.ts`: fast-check reads a property's return value, and Vitest's `expect()` returns one where Jest's returned `undefined`, so the expression-bodied property now has a block body.
- `child_process` (bare specifier, as `src/` imports it) is the only mock `entry-points.test.ts` needs; `vi.resetModules()` keeps the mock registry.
- Phase 2: TS 7.0.2 typechecks both configs with no new errors, and accepted `esModuleInterop: true` (only `false` is an error); removed anyway since it's always on. `dist/` is byte-identical to the TS 6 build. `tsc --watch` works.
- Phase 3 style: `src/`+`scripts/` used semicolons and `test/` didn't; the user chose **no semicolons** everywhere, width 120 (least churn for both folders), single quotes. oxfmt 0.83.
- Phase 3 file types: TS/JS, Markdown, YAML, CSS and JSON are formatted. Skipped: `*.html` (whitespace-sensitive output like `<strong class="brand"\n>` reads worse), and the JSON that tools write (`package.json`; `server.json` and `plugins/**/*.json` from `sync-version.js`), so release PRs pass `format:check`.
- Phase 4: oxlint 1.98 + oxlint-tsgolint 7.0.2009; `correctness` and `suspicious` both `error`. No real bugs found: every flagged promise in `src/admin/app.ts` already had its own `try/catch` (now marked `void`), and `proxy-server.ts`'s `runCommand` handles async failures itself.
- Rules turned off, and why: `no-base-to-string` (deliberate `String()` coercion of untrusted headers/JSON/yargs values, already guarded); `no-unsafe-type-assertion` (43 DOM/JSON-boundary casts; replacing them with type guards is its own refactor); `no-unnecessary-type-parameters` (`$<T>()` mirrors `querySelector<T>`); `unicorn/consistent-function-scoping` (helpers kept next to their only caller); `import/no-named-as-default-member` (fast-check's documented `fc.*` style). Tests: `vitest/require-mock-type-parameters` and `unbound-method` (`expect(mock.method)`); fuzz tests: `no-conditional-expect` (properties branch on generated input); `src/bin-running.ts`: `no-unassigned-import` (side-effect import is the point).
- Rule options: `no-misused-promises` with `checksVoidReturn.arguments: false` (async event listeners that catch their own errors); `no-unused-vars` with `ignoreRestSiblings` (`build-mcpb.js` drops keys with a rest spread).
- `isTTY` is `undefined` at runtime for pipes although Node types it `boolean`, hence `?? false` in `output.ts`.
