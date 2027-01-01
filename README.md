[Tiếng Việt](./README.vi.md) | **English**

# the Core

**A local engineering notebook and AI traffic controller** — zero external packages (`0` npm dependencies, Node.js 24+).

Node.js 24+ · 0 npm dependencies · MIT License · Companion: [the Assistant](https://github.com/Lier6/The-Assistant)

[Quick Start](#quick-start) · [Features](#what-it-helps-you-do) · [CLI Reference](#cli-reference) · [Routing Preset](#curated-routing-preset) · [Limits](#limits) · [Architecture](#developer--architecture-reference)

> **Understand it in 30 seconds:** Think of **the Core** as two quiet helpers living in one folder:
> 1. **A traffic controller** that reads your task, sends easy questions to fast/light AI models, sends hard problems to stronger ones, and temporarily pauses any model that hits rate limits.
> 2. **An organized engineering notebook** that saves solutions to real bugs as plain Markdown files, separates notes by project, locks important lessons so nothing overwrites them, and blocks password/secret leaks automatically.

![What the Core does](./docs/images/core-architecture.svg)

---

## What It Helps You Do

- **Stretch your AI quota further:** sorts simple vs. complex prompts (English and Vietnamese) without spending AI tokens, and tells brief rate limits (`429`) apart from "quota used up" lockouts.
- **Stop solving the same bug twice:** saves verified fixes as plain Markdown files you own, can search, back up, and read without this tool.
- **Keep projects separate:** lessons from Project A don't pollute Project B, and critical ones can be locked against edits and aging.
- **Keep secrets safe by default:** blocks `.env` password files, rejects unsafe folder links, and hides tokens/keys before printing.
- **Small and easy to audit:** only Node.js 24 built-ins, with no web server, chat bot, or background daemon.
- **Alone or with Discord:** runs in your terminal/editor, or connects to [the Assistant](https://github.com/Lier6/The-Assistant) for remote control.

---

## Quick Start

You need Node.js 24+ and Git. Clone into your own folder such as `~/apps` (never `/opt`):

```bash
mkdir -p ~/apps && cd ~/apps
git clone https://github.com/Lier6/The-Core.git the-core
cd the-core
test -f config/routing.local.json || cp config/routing.preset.agy-claude.example.json config/routing.local.json
node bin/the-core.ts memory rebuild --json
node bin/the-core.ts route auto --prompt "fix a typo in the README" --dry-run --json
```

The `test -f` guard never overwrites an existing `routing.local.json`. Optional `claude-*` and `codex` groups start disabled until you turn them on ([details](#curated-routing-preset)). `route auto --dry-run` writes nothing; run `node bin/the-core.ts selfcheck --strict --json && npm test` to verify your setup.

Prefer to let your AI CLI (`agy`, `claude`, or `codex`) configure it? Paste the one prompt from [`docs/SETUP.md`](./docs/SETUP.md) ([Tiếng Việt](./docs/SETUP.vi.md)).

---

## CLI Reference

**Everyday commands**

```bash
# Pick a model tier for a task (0 AI tokens used)
node bin/the-core.ts route auto --prompt "fix a typo in the README" --dry-run --json

# Search saved lessons
node bin/the-core.ts memory search "stream-json" --compact --json

# Record a verified lesson
node bin/the-core.ts learning record --title "..." --content "..." --tags a,b --verified --json

# Preview duplicate merges and stale unverified archiving (add --apply to write)
node bin/the-core.ts memory maintain --json

# Verify setup and run tests
node bin/the-core.ts selfcheck --strict --json && npm test
```

<details>
<summary><b>Full CLI reference</b></summary>

**Routing and config**

```bash
node bin/the-core.ts config validate [--config <path>] --json
node bin/the-core.ts route <fast|low|medium|high> [--provider <p>] [--model <m>] [--provider-headroom <cli=%,...>] [--dry-run] --json
node bin/the-core.ts route auto --prompt "..." [--min-tier <fast|low|medium|high>] [--escalate-ambiguous <fast|low|medium|high>] [--provider-headroom <cli=%,...>] [--dry-run] --json
node bin/the-core.ts route decompose --prompt "..." --json
```

**Memory and learning**

```bash
node bin/the-core.ts memory add --title "..." --content "..." --tags a,b --verified --json
node bin/the-core.ts memory search "stream-json" [--limit <n>] [--include-archived] [--compact] [--max-chars <n>] --json
node bin/the-core.ts memory rebuild --json
node bin/the-core.ts memory maintain [--apply] [--stale-days <n>=180] --json  # dry run without --apply
node bin/the-core.ts memory maintain --undo --json  # revert latest applied run; restored lessons are never cleaned up again
node bin/the-core.ts learning record --title "..." --content "..." --tags a,b --verified --json
node bin/the-core.ts learning lock <id> --json
node bin/the-core.ts learning locked [--limit <n>] --json
node bin/the-core.ts learning unlock <id> --confirm-unlock <id> --reason <text> --json
node bin/the-core.ts learning archive <id> --json
node bin/the-core.ts learning supersede <id> --by <replacement-id> --json
node bin/the-core.ts learning promote <id> --skill <slug> --json
node bin/the-core.ts learning sync [--check|--dry-run] --json
```

**Skills and radar**

```bash
node bin/the-core.ts skills list --json
node bin/the-core.ts skills propose [--tag <tag>] [--dry-run] --json
node bin/the-core.ts skills candidates [--status <pending|approved|rejected|all>] --json
node bin/the-core.ts skills approve <slug> [--by <actor>] [--note <text>] --json
node bin/the-core.ts skills reject <slug> [--by <actor>] [--note <text>] --json
node bin/the-core.ts radar config validate --json
node bin/the-core.ts radar scan [--dry-run] --json
```

`radar scan` considers repositories in any language (add `languages` to a profile to limit it) and reads up to 3 GitHub result pages when the first has too few new repos.

The radar config has two optional settings, both off by default: `"rankBy": "relevance"` orders repositories by how many topics/keywords they mention (name, description, topics) before the results are cut; `"avoidTerms": [...]` drops repositories that mention any of those words. Each result carries `createdAt`, `ownerType` and `fastStars` (at most 90 days old and averaging 100+ stars a day; only an estimate, since there is no star history).

A generated skill is described by its topic and lesson titles (240 characters at most) and lists source lessons by ID only. A pending candidate is rewritten when its description changes; approved and rejected ones are kept.

**Checks and handoff**

```bash
node bin/the-core.ts selfcheck --strict --json
node bin/the-core.ts handoff [--query <text>] [--compact] [--max-chars <n>] --json
node bin/the-core.ts insight --json
npm test
```

</details>

`learning unlock` is disabled by default: set `THE_CORE_ALLOW_UNLOCK=1` for that command.

*(When paired with [the Assistant](https://github.com/Lier6/The-Assistant), routing policies such as flexible/strict model pinning and tier/capability priority can be toggled live in Discord via `/model`.)*

---

## Curated Routing Preset

Copy `config/routing.preset.agy-claude.example.json` straight to `config/routing.local.json` instead of editing placeholders from scratch. Optional `claude-*` and `codex` groups start `"disabled": true` — flip `claude-*` to `false` when `CLAUDE_CLI_ENABLED=true`.

| Tier | Groups in the tier | Typical Role |
| --- | --- | --- |
| `high` | `neon-coding`, `orchestrator-neon`, `claude-opus` *(opt-in)*, `carbon-deep`, `orchestrator-carbon`, `claude-sonnet` *(opt-in)* | Single-repo coding/architecture (`neon-coding`), `deep_audit` (`claude-opus`), `system_architect` (`carbon-deep` / `orchestrator-carbon`) |
| `medium` | `orchestrator-neon`, `claude-sonnet` *(opt-in)*, `neon-coding`, `light-ops` | Multi-file feature work & tests |
| `low` | `light-ops` (`gemini-helium-medium`), `claude-sonnet` *(opt-in)*, `fast-triage` | Targeted edits, ops checks, config tweaks |
| `fast` | `fast-triage` (`gemini-helium-low`), `light-ops`, `claude-sonnet` *(opt-in, delegated Haiku only)* | Triage, log compression, quick lookups |

- **Auto version matching:** `the-core` stays a pure offline JSON router (it does not call `agy models` itself). Once family names are in `config/routing.local.json`, **the Assistant** (`src/adapters/agy-model-resolver.ts`) automatically matches new version numbers from `agy models` across releases, and Claude short aliases (`opus`/`sonnet`/`haiku`) follow the latest release automatically.

### How the router picks a model

The "Groups in the tier" column is **not** a fixed priority: the first group is not picked automatically. `route auto` does this in order:

1. **Picks the load tier** from the prompt. Requests to rewrite, redo or switch framework are sized by what is being redone: a whole system or "the whole module" is `high`, one module is `medium`, one function is `low` or `medium`, rewording text is light work. A clause after a comma, "and", "then", "rồi" or "so" that names nothing takes the object of the one before; whatever follows "but", "until", "so", "nhưng", "để" or "đến khi" does not count toward the scope, including a port target named there ("so it is easy to port to Python"); a refusal such as "đừng A hay B" ("don't A or B") covers both verbs ("so rewrite…" and "so please/let's/we should rewrite…" are still requests); the object and scope are looked for within about 400 characters after each verb. `all`/`tất cả` count as whole scope only right after the verb, right before the thing being redone, or at the end of a clause ("handles all requests" does not). Asking for a text *about* a rewrite ("write a commit message for the system refactor") or running a build again ("rebuild the app and redeploy") does not count as a rewrite. With too little to go on, the result says `ambiguous: true`; a missing object alone does not lower confidence when the request is already `medium` or `high` for another reason.
2. **Drops unusable groups:** disabled, cooling down after running out of quota, or listed in `--exclude-groups`. Only when a tier has no usable group does it move to the fallback tiers (`fallbackTiers`).
3. **Scores task fit:** each group's `capabilities` against the kind of work (a security review wants `audit`, a feature wants `orchestrator`).
4. **Weighs quota** when you pass `--provider-headroom <cli=percent left>`: within a tier, a CLI below 20% goes last; the others get a bonus in 25% steps (an unlisted CLI counts as 50%).
5. **Breaks ties** with the table order (with quota given, the CLI with more left comes first).

Forcing `--model` or `--provider` puts matching groups ahead of everything. **the Assistant** passes the quota figures for you.

### 3 real examples

Use this preset with `claude-opus` and `claude-sonnet` set to `"disabled": false` in `config/routing.local.json`. `--dry-run` writes nothing. The prompts are Vietnamese: "rewrite the whole payment module", "add CSV export and write tests for src/report.ts", "review the security of the whole system".

```bash
node bin/the-core.ts route auto --prompt "Viết lại toàn bộ module thanh toán" --dry-run --json
node bin/the-core.ts route auto --prompt "Viết lại toàn bộ module thanh toán" --provider-headroom agy-cli=15,claude-cli=60 --dry-run --json
```

```bash
node bin/the-core.ts route auto --prompt "Thêm tính năng xuất CSV và viết test cho src/report.ts" --dry-run --json
node bin/the-core.ts route auto --prompt "Thêm tính năng xuất CSV và viết test cho src/report.ts" --provider-headroom agy-cli=15,claude-cli=60 --dry-run --json
```

```bash
node bin/the-core.ts route auto --prompt "rà soát bảo mật toàn bộ hệ thống" --dry-run --json
node bin/the-core.ts route auto --prompt "rà soát bảo mật toàn bộ hệ thống" --provider-headroom agy-cli=80,claude-cli=30 --dry-run --json
```

| Prompt | Tier | No quota given | With quota |
| --- | --- | --- | --- |
| Rewrite the whole payment module | `high` | `carbon-deep`: best architecture fit, though listed 4th | `agy` 15%, `claude` 60% → `claude-opus` |
| Add CSV export + tests | `medium` | `orchestrator-neon` | `agy` 15%, `claude` 60% → `claude-sonnet` |
| Security review of the whole system | `high` | `claude-opus`: best audit fit, though listed 3rd | `agy` 80%, `claude` 30% → `carbon-deep` |

See `groupId`, `modelId` and `classification` in the JSON for the result and the reason.

---

## Limits

- **Text/CLI only:** no buttons or GUI unless paired with **the Assistant**.
- **Bring your own Node 24 and AI CLIs:** no built-in models or free credits.
- **Pattern-based routing:** unusual wording can land on the wrong tier; override with `--min-tier`, `--escalate-ambiguous`, or an explicit tier.
- **Periodic tidying helps:** archiving or promoting old lessons keeps search sharp.

---

## Developer & Architecture Reference

**9 core modules (`src/`)**

| Module | Responsibility |
| --- | --- |
| `config/` | v3 routing schema and hot-reload |
| `circuit-breaker/` | 3-state `CLOSED -> OPEN -> HALF_OPEN` limiter (`429` vs quota lockout) |
| `router/` | 16-dimension EN/VI NFC classifier, `workloadRole`, and 0-token `Architect -> Worker` decomposition |
| `memory/` | Markdown SSOT, rebuildable `node:sqlite` FTS5 BM25 index, project scoping, decay, and locked lessons |
| `skill-loader/` | Fail-closed `SKILL.md` permission gate |
| `handoff/` | Compact CLI handoff JSON builder |
| `diagnostics/` | `selfcheck` and `insight` health/usage reporting |
| `radar/` | Read-only GitHub topic scan with untrusted-content sanitizer |
| `safety/` | `.env`, symlink, and secret-leak guards |

- **Config files:** `config/routing.example.json` (neutral test template), `config/routing.preset.agy-claude.example.json` (curated hybrid preset), `config/routing.specialty.example.json` (neutral role-based example), `config/routing.local.json` (your gitignored config).
- **Hard boundary:** no daemon, bot, cron, or HTTP server inside `src/` or `bin/`.
- **Verification:** `npm test`, `node bin/the-core.ts selfcheck --strict --json`, `node bin/the-core.ts learning sync --check --json`.

## License

MIT — see [LICENSE](./LICENSE).
