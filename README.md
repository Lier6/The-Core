[Tiếng Việt](./README.vi.md) | **English**

# the Core

**the Core** is a zero-dependency Node.js 24 (`node:sqlite`, native TypeScript strip-types, **0 npm dependencies**) local JSON CLI core for **self-learning engineering memory**, **dynamic model routing**, **quota/429 circuit breaking**, **skill-candidate curation**, and **fail-closed safety checks**. It stands alone as a pure CLI library or pairs with **the Assistant** (`bin/the-assistant.ts`) in a two-repository MIT-licensed stack.

- CLI entrypoint: `bin/the-core.ts` (package: `the-core`)
- Companion orchestrator: **the Assistant** (`bin/the-assistant.ts`, package: `the-assistant`)

## Quick Setup & Routing Options

Configure capability priority in `config/routing.local.json` (`routing.capabilityMode`), env var `THE_CORE_CAPABILITY_MODE`, or per-command CLI flags:

| Option | Values | Behavior |
| --- | --- | --- |
| `capabilityMode` (`THE_CORE_CAPABILITY_MODE`, `--capability-mode`) | `tier_first` *(default)* | Keeps tier order (`tIdx`) ahead of capabilities; applies capability filtering only when `--capabilities` is explicit (no auto-inference in `route auto`). |
| | `capability_first` | Prioritizes capability-matching groups ahead of tier order and auto-infers `reasoning`/`code` in `route auto`. |
| `--dry-run` | boolean flag | Previews routing decisions without consuming `HALF_OPEN` circuit-breaker probes. |

> When paired with **the Assistant**, both **pinned-model policy** and **capability mode** can be set in `.env` at install time or toggled live in Discord via `/setting`.

## Self-Learning & Knowledge Engineering Highlights

**the Core** turns everyday debugging and repository exploration into durable, auditable knowledge without pulling in external frameworks or databases:

- **Markdown SSOT + Rebuildable FTS5 Search:** Lessons are saved as plain Markdown files (`data/memory/<id>.md`) with importance scores, **project scoping** (`global` or `project:<slug>`), **temporal decay**, and **reinforcement scoring**, indexed into `node:sqlite` FTS5 (BM25) with safe query escaping and SQL `LIKE` fallback. The SQLite index is 100% rebuildable from Markdown.
- **Dual-Memory Separation:** **the Core** stores verified technical/code lessons only (scoped so projects never cross-contaminate `skills propose`). When paired with **the Assistant**, personal preferences, habits, `MEMORY.md`, and FTS5 session recall stay separate inside **the Assistant** (`~/.the-assistant/`).
- **Explicit Lesson Lifecycle & Locked Lessons:** Entries transition cleanly across `active`, `archived`, `superseded`, and `promoted_to_skill` — never silently hard-deleted. `learning lock <id>` moves critical lessons to `data/memory/locked/` (`locked: true`, exempt from temporal decay, shadowed unlocked copies flagged in `selfcheck`/`insight`), listed via `learning locked`, and fail-closed `learning unlock` requires `THE_CORE_ALLOW_UNLOCK=1` plus `--confirm-unlock <id>` and `--reason`.
- **Skill Candidate Pipeline:** Groups verified active lessons into draft `SKILL.md` candidates (`skills propose`), tracks review status (`pending` / `approved` / `rejected`), and enforces strict path/symlink/secret permission gates.
- **Hot-Repo Radar Extraction:** Scans configured open-source topics read-only, sanitizes untrusted README content against prompt injection and secret leaks, and emits structured learning candidates.
- **16-Dimension Load Routing, Capability Failover & Phased Splitting:** Classifies EN/VI prompts across 16 deterministic dimensions (`loadLevel: NHE | VUA | NANG`, `category`), maps tiers (`fast` / `low` / `medium` / `high`) to neutral model groups with intra-group backup failover (`excludeModels`, `requiredCapabilities`, `fallbackCandidates`), plans 0-token `Architect -> Worker` load decomposition (`route decompose`), and protects accounts via a persistent `CLOSED -> OPEN -> HALF_OPEN` breaker separating short `429` rate limits from long `quota_exhausted` cooldowns.

## Pros & Cons of the `the Core` + `the Assistant` Combo

### Strengths (Pros)
- **Zero npm dependencies on Node.js >=24:** Pure native runtime (`node:sqlite`, TS strip-types) keeps the attack surface minimal and runs comfortably on modest Linux servers, homelabs, or VPS hosts.
- **Compounding self-learning loop & Dual-Memory:** Combines project-scoped Markdown lessons with temporal decay/reinforcement, FTS5 BM25 retrieval (kept separate from personal `MEMORY.md`/`/recall` in **the Assistant**), human-approved dynamic skills, and dual-sandbox hot-repo radar into a repeatable engineering workflow.
- **Usable standalone or paired:** **the Core** contains zero background daemon, chat bot, cron, or HTTP proxy/gateway code — adopt it by itself inside any terminal/editor workflow or connect it to **the Assistant** for outbound-only Discord HITL orchestration (zero public inbound ports; opt-in Fleet binds localhost/private network with token auth).
- **Fail-closed safety, load splitting & quota protection:** Blocks `.env`/secret mutations, escaping symlinks, and leaks by default; combines 16-dimension routing (`tier_first`/`capability_first`), 0-token `Architect -> Worker` load decomposition, and a breaker isolating transient `429` spikes from account-level quota exhaustion.
- **Strict 2-repo MIT boundary:** Clean separation where **the Assistant** consumes **the Core** solely via CLI `--json`.

### Trade-offs (Cons)
- **No desktop visual diff GUI:** When paired with **the Assistant**, code diff reviews happen via Discord threads, `/worktree action:inspect`, or your terminal rather than an embedded desktop editor.
- **Requires Node.js >=24 & user-provided CLIs:** **the Core** ships no LLM SDK or hosted inference; full automated execution requires external CLIs (`agy`, optional `claude`/`codex`) and your own subscriptions/API keys, with periodic smoke checks when upstream flags evolve.
- **Setup overhead for remote orchestration:** Running **the Core** standalone is instant, while enabling **the Assistant** remotely requires a Discord bot/guild, allowlisted user IDs, systemd/env hardening (and node agents/tokens if enabling Fleet).
- **Single-operator / small-team focus:** Built on local Markdown + SQLite rather than multi-tenant cloud services or visual no-code pipelines.
- **Memory still benefits from periodic curation:** While `project:<slug>` scoping, Dual-Memory separation, and temporal decay curb cross-project noise, keeping recall sharp still relies on periodic `archive` / `supersede` / `promote` maintenance and keeping personal `MEMORY.md` concise.
- **Heuristic routing:** Load tier and `workloadRole` come from EN/VI regex heuristics (Unicode NFC normalized); unusual phrasing can still be misclassified, so pass `--min-tier`, `--escalate-ambiguous`, or an explicit tier when it matters.
- **Fail-closed locked lessons:** Once locked (`learning lock <id>`), rewrites, `archive`, `supersede`, and `promote` are blocked by default until explicitly unlocked via `THE_CORE_ALLOW_UNLOCK=1`.

## 3-Layer Boundary

```mermaid
flowchart LR
    U["IDE / Terminal / Operator"] --> C["the Core (bin/the-core.ts — JSON CLI)"]
    A["the Assistant (bin/the-assistant.ts — optional)"] -->|"CLI --json (no internal imports)"| C
    C --> M["data/memory/*.md + node:sqlite FTS5"]
    C --> B["Dynamic Router + Circuit Breaker"]
    C --> S["Skill Loader + Candidates + Radar"]
```

No background daemon, chat bot, cron scheduler, or HTTP proxy/gateway lives inside `src/` or `bin/`.

## 9 Core Modules (`src/`)

- **`src/config/`** — Schema & validator for 2-tier dynamic routing (`fast`, `low`, `medium`, `high` → configured model groups) with **atomic fail-safe hot-reload** (`RoutingConfigStore`). Zero hardcoded model names in logic.
- **`src/circuit-breaker/`** — Persistent 3-state machine (`CLOSED` → `OPEN` → `HALF_OPEN`) per model group, separating `429 rate-limit` cooldowns from long `quota_exhausted` lockouts via `node:sqlite`.
- **`src/router/`** — `DynamicRouter` resolving abstract tiers (`fast | low | medium | high`), 16-dimension EN/VI `classifyPromptTier` (`NHE`/`VUA`/`NANG`), capability & intra-group backup model selection (`requiredCapabilities`, `excludeModels`, `fallbackCandidates`), and 0-token phased load decomposition (`planLoadDecomposition`).
- **`src/memory/`** — Markdown SSOT lessons (`data/memory/<id>.md`) + rebuildable `node:sqlite` FTS5 (BM25) index with safe escaping, SQL `LIKE` fallback, and importance scoring (`0..1`).
- **`src/skill-loader/`** — Zero-dependency `SKILL.md` / `AGENTS.md` scanner with **fail-closed permission gate** (blocks sensitive paths, escaping symlinks, read errors, and secret leaks; explicit roots via `config/routing.local.json` `skills.allowedDirs` or `THE_CORE_SKILL_ALLOWED_DIRS`).
- **`src/handoff/`** — Compact context handoff builder (Git state, routing decision, memory hits, skills) for direct CLI consumption via `handoff --json`.
- **`src/diagnostics/`** — Read-only `selfcheck` (config, memory drift, skill gate, legacy checks) and `insight` (memory, skill, and optional breaker/event telemetry summary).
- **`src/radar/`** — Hot-repo survey via the GitHub API (`radar config validate` / `radar scan`): repo content is treated as untrusted (prompt-injection/secret patterns are filtered), and seen repos are tracked in `data/radar/seen.json` to avoid repeats.
- **`src/safety/`** — Blocks overwriting `.env`, `.env.*`, and `*.env` (allows only `*.env.example/sample/template`), enforces path boundaries, and redacts secrets/tokens/`USER_HOME` paths in outputs.

## 2D routing: load tier × `workloadRole`

`route auto` also returns a `workloadRole` (`system_architect`, `deep_architect`, `deep_audit`, `agentic_coding`, `ops_diagnostic`, `targeted_edit`, `fast_triage`) and `preferredCapabilities`, which favour a suitable model group within the tier. Override with `--preferred-capabilities a,b`. A specialty-based sample lives in `config/routing.specialty.example.json` (`claude`/`codex` groups are disabled by default; set real model names in `config/routing.local.json`).

Prompts are normalized to Unicode NFC (so Vietnamese typed on macOS/iOS classifies identically) with expanded recognition for stack traces/error codes and colloquial small code edits; low-signal or near-boundary prompts return `ambiguous: true` with lowered `confidence`, long unclassified prompts lift to `low`, and `route auto` supports `--min-tier` / `--escalate-ambiguous`.

## Example Config

- `config/routing.example.json`: defines neutral load tiers (`heavy-high`, `heavy-medium`, `light-low`, `fast-low`) mapped across `loadTier` (`fast`/`light`/`heavy`) × `reasoning` (`low`/`medium`/`high`), separate tier primaries (`sharedPrimaryTiers: []`), `disabled` flags, plus disabled scaffolds for `claude` and `codex` (no SDK/HTTP drivers included). Put local overrides in `config/routing.local.json` (gitignored).

## Quick CLI Reference

```bash
node bin/the-core.ts config validate --json
node bin/the-core.ts route high [--breaker-db <path>] [--capabilities a,b] [--capability-mode tier_first|capability_first] [--exclude-models m1,m2] [--dry-run] --json
node bin/the-core.ts route auto --prompt "..." [--capabilities a,b] [--capability-mode tier_first|capability_first] [--min-tier <fast|low|medium|high>] [--escalate-ambiguous <fast|low|medium|high>] [--exclude-models m1,m2] [--dry-run] --json
node bin/the-core.ts route decompose --prompt "..." --json
node bin/the-core.ts memory add --title "..." --content "..." --tags a,b --verified --json
node bin/the-core.ts memory search "stream-json" [--include-archived|--include-history] [--compact] [--max-chars <n>] --json
node bin/the-core.ts memory rebuild --json
node bin/the-core.ts learning record --title "..." --content "..." --tags a,b --verified --json
node bin/the-core.ts learning lock <id> [--root <dir>] --json
node bin/the-core.ts learning locked [--root <dir>] [--limit <n>] --json
node bin/the-core.ts learning unlock <id> --confirm-unlock <id> --reason <text> [--root <dir>] --json
node bin/the-core.ts learning archive <id> [--root <dir>] --json
node bin/the-core.ts learning supersede <id> [--by <replacement-id>] [--root <dir>] --json
node bin/the-core.ts learning promote <id> --skill <slug> [--root <dir>] --json
node bin/the-core.ts learning sync --check --json
node bin/the-core.ts skills list --json
node bin/the-core.ts skills debug-info --json
node bin/the-core.ts skills propose [--tag <tag>] [--lesson <id1,id2>] [--dry-run] [--include-content] --json
node bin/the-core.ts skills candidates [--status <pending|approved|rejected|all>] [--include-content] --json
node bin/the-core.ts skills approve <slug> [--by <actor>] [--installed-path <path>] --json
node bin/the-core.ts skills reject <slug> [--by <actor>] [--note <text>] --json
node bin/the-core.ts handoff --tier medium [--query "..."] [--compact] [--max-chars <n>] --json
node bin/the-core.ts selfcheck --strict --json
node bin/the-core.ts insight --json
node bin/the-core.ts --help
npm test
```

## License

MIT — see [LICENSE](./LICENSE).
