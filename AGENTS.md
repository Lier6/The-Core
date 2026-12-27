# AGENTS.md — `the-core`

## Hard Constraints
- **Zero dependencies**: `0` npm dependencies/devDependencies. Runs directly on Node.js `>=24` (`node:sqlite`, TypeScript strip-types). Do not modify `package.json` to add packages.
- **No runtime bloat**: NEVER add daemon, cron, Discord bot, HITL server, orchestrator, or HTTP proxy/gateway into `src/` or `bin/`.
- **3-layer boundary**: Keep this repo a pure local JSON CLI core decoupled from the IDE/CLI tool and `the-assistant`.
- **Branch protection**: Do not merge, rebase, or push to `main` without explicit approval.

## Safety Rules (Fail-Closed)
- Always fail closed via `SafetyError` (CLI exit code `21`) on boundary, symlink, or secret violations.
- Block reading/writing `.env`, `.env.*`, and `*.env` (allow only `*.env.example`, `*.env.sample`, `*.env.template`).
- Block symlinks escaping allowed roots by default. Explicit extensions are allowed only via `config/routing.local.json` (`skills.allowedDirs`) or `THE_CORE_SKILL_ALLOWED_DIRS`.
- Redact secrets, tokens, and `USER_HOME` paths in outputs and diagnostics (`redactDiagnosticText` / `redactDiagnosticUnknown`).
- Never overwrite local user configs (`config/routing.local.json`). Keep `config/routing.example.json` clean and generic.

## Self-Learning Loop (3 Touchpoints)
Use only real commands implemented in `bin/the-core.ts`:
1. **Session start (recall context):**
   - `node bin/the-core.ts handoff --query "<topic>" [--compact] [--max-chars <n>] --json`
   - `node bin/the-core.ts memory search "<topic>" [--include-archived|--include-history] [--compact] [--max-chars <n>] --json`
2. **Session end (record, maintain lifecycle & sync verified lessons):**
   - `node bin/the-core.ts learning record --title "<title>" --content "<text>" --tags a,b --verified --json`
   - `node bin/the-core.ts learning lock <id> [--root <dir>] --json` (moves to `data/memory/locked/`; the CLI then refuses any rewrite and exempts it from temporal decay)
   - `node bin/the-core.ts learning locked [--root <dir>] [--limit <n>] --json`
   - `node bin/the-core.ts learning unlock <id> --confirm-unlock <id> --reason <text> [--root <dir>] --json` (fail-closed; requires `THE_CORE_ALLOW_UNLOCK=1`)
   - `node bin/the-core.ts learning archive <id> [--root <dir>] --json`
   - `node bin/the-core.ts learning supersede <id> [--by <replacement-id>] [--root <dir>] --json`
   - `node bin/the-core.ts learning promote <id> --skill <slug> [--root <dir>] --json`
   - `node bin/the-core.ts learning sync --json`
   - `node bin/the-core.ts skills propose [--tag <tag>] [--lesson <id1,id2>] [--slug <slug>] [--dry-run] [--include-content] --json`
   - `node bin/the-core.ts skills candidates [--status <pending|approved|rejected|all>] [--include-content] --json`
   - `node bin/the-core.ts skills approve <slug> [--by <actor>] [--installed-path <path>] --json`
   - `node bin/the-core.ts skills reject <slug> [--by <actor>] [--note <text>] --json`
3. **Read-only checks:**
   - `node bin/the-core.ts learning sync --check --json`
   - `node bin/the-core.ts insight --json`
   - `node bin/the-core.ts route <fast|low|medium|high> [--breaker-db <path>] --json`

## Standard Offline Verification
Run these before committing changes:
- `npm test`
- `node bin/the-core.ts selfcheck --json`
- `node bin/the-core.ts selfcheck --strict --json`
- `node bin/the-core.ts insight --json`
- `node bin/the-core.ts learning sync --check --json`

## Repository Map
- `bin/the-core.ts` — CLI entrypoint (8 command groups: `config`, `route`, `memory`, `learning`, `skills`, `handoff`, `selfcheck`, `insight`, plus `radar`).
- `src/` — Core modules: `config`, `circuit-breaker`, `router`, `memory`, `skill-loader`, `handoff`, `diagnostics`, `radar`, `safety`.
- `tests/` — Native `node:test` suites (`node --test tests/*.test.ts`).
- `config/routing.example.json` — Example neutral 2-tier dynamic routing (`fast`/`light`/`heavy` load tiers × `low`/`medium`/`high` reasoning, separate tier primaries, `disabled` flags, plus disabled `claude`/`codex` scaffolds) and breaker policy.
- `data/memory/` — Markdown source of truth for lessons with lifecycle `status` (`active`, `archived`, `superseded`, `promoted_to_skill`, never hard-deleted); SQLite FTS5 index is rebuildable via `memory rebuild` / `learning sync`.
- `data/skill-candidates/` — Draft skill candidates (`<slug>/SKILL.md` + `candidate.json`) proposed from verified active lessons (gitignored except `.gitkeep`).

## Working Protocol
- **Stop & ask**: If a command or test fails 2–3 times consecutively on the same issue, stop retrying and ask the user with concise error evidence.
- **No speculative edits**: Change only files inside task scope; do not refactor unrelated code.
- **TypeScript conventions**: Use explicit `.ts` extensions in relative imports and `node:` prefixes for built-ins (`noEmit`, `NodeNext`, `strict: true`, `erasableSyntaxOnly: true`, `verbatimModuleSyntax: true`).
