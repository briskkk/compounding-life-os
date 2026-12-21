# Repository Guidelines

## Required Project Context

Before starting a task, read `context/AI_INSTRUCTIONS.md`, then follow the startup order in `context/README.md`. The canonical context and accepted ADRs define shared project knowledge across coding agents. Do not rely on chat history or this file alone, and always inspect task-relevant code before editing.

If a task explicitly changes an accepted decision, document the replacement ADR and update `context/DECISIONS.md`. Current user instructions still define the task; existing uncommitted changes belong to the user and must be preserved.

## Project Structure & Module Organization

This is a strict-TypeScript Next.js 15 application. Routes and API handlers live in `src/app/`; React components are in `src/components/`. Put calculations in `src/lib/engine/`, market adapters in `src/lib/market/`, unit tests in `src/test/`, and browser tests in `e2e/`. Prisma schemas, migrations, RLS policy, and seeds live in `prisma/`; operational utilities are under `scripts/`.

The transaction ledger is the source of truth. Derive positions, snapshots, and performance by replaying transactions rather than introducing mutable balance records.

## Build, Test, and Development Commands

- `npm ci` installs locked dependencies and generates the Prisma client.
- Only ever run `prisma generate` against the default `prisma/schema.prisma`. The generated client bakes in the schema's datasource URL; generating from `schema.test.prisma` (which exists only for `db push --skip-generate` in the Vitest global setup) silently repoints the dev app at `test.db`.
- `npm run db:migrate` updates the local SQLite database.
- `npm run db:init` creates an empty workspace (destructive, auto-backups first). Demo data exists only as an E2E fixture (`e2e/seed.ts`); there is no `db:seed` script.
- `npm run dev` starts the development server at `http://localhost:3000`.
- `npm test` runs Vitest once.
- `npm run build` builds production output and checks TypeScript.
- `npm run test:e2e` prepares an isolated seeded SQLite database, builds to `.next-e2e`, and runs Playwright on port 3200.

Development, production, and E2E use `.next-dev`, `.next`, and `.next-e2e` respectively. Keep their configured ports distinct; do not point two processes at the same dist directory. The webpack filesystem cache is disabled in `next.config.ts` (`config.cache = false`) because it repeatedly served stale CSS after edits — do not re-enable without verifying the fix. Even with the cache disabled, a long-running `next dev` can silently keep serving the `globals.css` compiled at startup (manifest updates but `.next-dev/static/css/app/layout.css` never recompiles, and `touch` does not trigger it). After editing `globals.css`, verify the compiled CSS or simply restart `npm run dev` — deleting `.next-dev/cache` alone is not enough.

## Coding Style & Naming Conventions

Use two-space indentation, single quotes, no semicolons, and trailing commas in multiline constructs. Use `PascalCase` for components and types, `camelCase` for functions and variables, and kebab-case filenames such as `valuation-toggle.tsx`. Prefer `@/` imports from `src/`. Keep engine modules deterministic; validate external inputs with Zod. No formatter or linter is configured, so match surrounding code and run the build.

## Testing Guidelines

Vitest discovers `src/test/**/*.test.ts`; use descriptive, behavior-oriented names. Playwright specs use `e2e/*.spec.ts` for routes and workflows. There is no fixed coverage threshold, but behavioral changes should cover success paths and important edge cases. For UI or API changes, run `npm test`, `npm run build`, and `npm run test:e2e`.

**Mandatory E2E Pre-Flight Rules (UI / Navigation / Route / Layout changes)**:
- Before committing any change touching navigation, routes/query params, button labels, or above-the-fold layout height, search `e2e/*.spec.ts` for impacted routes/labels and run the affected Playwright specs locally (e.g., `npx playwright test e2e/holdings.spec.ts e2e/terminal.spec.ts`) in addition to `npm test` and `npm run build`.
- Write resilient E2E assertions: prefer `{ exact: true }` for nav/button locators that share prefixes (e.g., `看盘` vs `今日看盘`), and assert URL `pathname` + key params rather than brittle full-href string equality when optional context params may be appended.

## Commit & Pull Request Guidelines

- **Branch & PR Workflow (Default)**: Do **not** push feature, UI, navigation, or API changes directly to `main`. Create a scoped feature/fix branch from latest `origin/main`, push the branch, open a GitHub Pull Request (`gh pr create`), and merge via Squash Merge only after CI (unit tests, build, and full E2E suite) passes (prefer `gh pr merge --auto --squash` when auto-merge is enabled). Direct pushes to `main` are reserved only for trivial typo/docs-only fixes when explicitly requested by the user.
- **Post-Merge Auto-Deploy**: Merging a PR into `main` triggers `.github/workflows/ci.yml`; once `CI` succeeds on `main`, `.github/workflows/deploy.yml` automatically connects to the production server via SSH (using repository secrets `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_SSH_KEY`) and runs `deploy/server-update.sh` (with `flock` locking, Docker rebuild, image prune, and health check). Manual re-deploy is also available via `gh workflow run deploy.yml`.
- History uses Conventional Commit prefixes, currently `feat:`, followed by a concise description. Continue with forms such as `fix: preserve cash settlement on reversal`. Keep commits narrowly scoped. Pull requests should explain user and data-model impact, link issues, list verification commands, and include screenshots for visual changes. Call out migrations, environment variables, and backup considerations.

## Security & Configuration

Never commit database files, backups, API keys, or connection strings. Pass configuration such as `DATABASE_URL`, `MARKET_PROVIDER`, and `BRAND_NAME` through the environment. Preserve family scoping, authorization checks, and audit-chain behavior when changing data access.

## Operational Notes

- Deleting rows from SQLite via `sqlite3` CLI does **not** cascade (foreign keys are off by default in that shell) and leaves orphaned `Member`/`Session` rows that break `User` includes (`family: null`). Clean up test fixtures through Prisma, or run `PRAGMA foreign_keys=ON;` first, then verify no orphans with `SELECT ... WHERE familyId NOT IN (SELECT id FROM FamilySpace)`.
- Reproducing CI/other-platform issues in Docker must **not** share the host `node_modules`: `npm ci` inside a Linux container rewrites platform-specific binaries (e.g. esbuild) and breaks the host toolchain. Copy the repo into the container (or use a separate volume) and run `npm ci` there.
- `next dev` restart is required after `globals.css` edits and after schema/`prisma generate` changes (see the stale-CSS note above); a long-running dev server can serve stale modules even when component hot reload looks healthy.
