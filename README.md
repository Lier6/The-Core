[Tiếng Việt](./README.vi.md) | **English**

# the Core

**A smart notebook and AI traffic controller that runs on your own computer** — **zero external packages** (`0` npm dependencies, Node.js 24+).

> **Understand it in 30 seconds:** Think of **the Core** as two quiet helpers living in one folder:
> 1. **A traffic controller** that reads your task, sends easy questions to fast/light AI models, sends hard problems to stronger ones, and temporarily pauses any model that hits rate limits.
> 2. **An organized engineering notebook** that saves solutions to real bugs as plain Markdown files, separates notes by project, locks important lessons so nothing overwrites them, and blocks password/secret leaks automatically.

![What the Core does](./docs/images/core-architecture.svg)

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

The `test -f` guard never overwrites an existing `routing.local.json`. The preset's optional `claude-*` groups stay off until you enable them ([details](#curated-routing-preset-configroutingpresetagy-claudeexamplejson)). `route auto --dry-run` writes nothing.

Prefer to let your AI CLI (`agy`, `claude`, or `codex`) do it? Paste the one prompt from [`docs/SETUP.md`](./docs/SETUP.md) ([Tiếng Việt](./docs/SETUP.vi.md)).

---

## What It Helps You Do

- **Stretch your AI quota further:** sorts simple vs. complex prompts (English and Vietnamese) without spending AI tokens, and tells brief rate limits (`429`) apart from "quota used up" lockouts.
- **Stop solving the same bug twice:** saves verified fixes as plain Markdown files you own, can search, back up, and read without this tool.
- **Keep projects separate:** lessons from Project A don't pollute Project B, and critical ones can be locked against edits and aging.
- **Keep secrets safe by default:** blocks `.env` password files, rejects unsafe folder links, and hides tokens/keys before printing.
- **Small and easy to audit:** only Node.js 24 built-ins, with no web server, chat bot, or background daemon.
- **Alone or with Discord:** runs in your terminal/editor, or connects to **the Assistant** for remote control.

---

## CLI Reference

**Routing and config**

```bash
node bin/the-core.ts config validate --json
node bin/the-core.ts route auto --prompt "..." [--min-tier <fast|low|medium|high>] [--escalate-ambiguous <fast|low|medium|high>] [--provider-headroom <cli=%,...>] [--dry-run] --json
node bin/the-core.ts route decompose --prompt "..." --json
```

**Memory and learning**

```bash
node bin/the-core.ts memory add --title "..." --content "..." --tags a,b --verified --json
node bin/the-core.ts memory search "stream-json" [--compact] [--max-chars <n>] --json
node bin/the-core.ts memory rebuild --json
node bin/the-core.ts memory maintain [--apply] [--stale-days <n>=180] --json  # merge duplicates, archive stale unverified lessons (dry run without --apply)
node bin/the-core.ts memory maintain --undo --json  # revert the latest applied run; restored lessons are never cleaned up again
node bin/the-core.ts learning record --title "..." --content "..." --tags a,b --verified --json
node bin/the-core.ts learning lock <id> --json
node bin/the-core.ts learning locked --json
node bin/the-core.ts learning unlock <id> --confirm-unlock <id> --reason <text> --json
node bin/the-core.ts learning sync --check --json
```

**Skills and radar**

```bash
node bin/the-core.ts skills propose [--tag <tag>] [--dry-run] --json
node bin/the-core.ts radar config validate --json
node bin/the-core.ts radar scan [--dry-run] --json
```

**Checks and handoff**

```bash
node bin/the-core.ts selfcheck --strict --json
node bin/the-core.ts handoff [--query <text>] [--compact] --json
node bin/the-core.ts insight --json
npm test
```

`learning unlock` is disabled by default: set `THE_CORE_ALLOW_UNLOCK=1` for that command.

*(When paired with **the Assistant**, routing policies such as flexible/strict model pinning and tier/capability priority can be toggled live in Discord via `/model`.)*

---

## Limits

- **Text/CLI only:** no buttons or GUI unless paired with **the Assistant**.
- **Bring your own Node 24 and AI CLIs:** no built-in models or free credits.
- **The router uses pattern rules:** unusual wording can land on the wrong tier; override with `--min-tier`, `--escalate-ambiguous`, or an explicit tier.
- **Periodic tidying helps:** archiving or promoting old lessons keeps search sharp.

---

## Curated Routing Preset (`config/routing.preset.agy-claude.example.json`)

Copy this ready-made preset straight to `config/routing.local.json` instead of editing placeholders from scratch (optional `claude-*` groups start `disabled: true` — flip to `false` when `CLAUDE_CLI_ENABLED=true`):

| Tier | Primary -> Fallback Order | Typical Role |
| --- | --- | --- |
| `high` | `neon-coding` → `orchestrator-neon` → `claude-opus` *(opt-in)* → `carbon-deep` → `orchestrator-carbon` → `claude-sonnet` *(opt-in)* | Single-repo coding/architecture (`neon-coding`), `deep_audit` (`claude-opus`), `system_architect` (`carbon-deep` / `orchestrator-carbon`) |
| `medium` | `orchestrator-neon` → `claude-sonnet` *(opt-in)* → `neon-coding` → `light-ops` | Multi-file feature work & tests |
| `low` | `light-ops` (`gemini-helium-medium`) → `claude-sonnet` *(opt-in)* → `fast-triage` | Targeted edits, ops checks, config tweaks |
| `fast` | `fast-triage` (`gemini-helium-low`) → `light-ops` → `claude-sonnet` *(opt-in, delegated Haiku only)* | Triage, log compression, quick lookups |

> **Balancing by quota left:** pass `--provider-headroom agy-cli=15,claude-cli=60` (percent left) to `route` and, within a load tier, the core weighs capability fit against quota: a CLI below 20% goes last, otherwise the one with more left gets a bonus and wins ties. Quota counts in 25% steps, so work does not bounce between CLIs. **The Assistant** passes this for you; without it, the order in the table applies.

> **How auto-updating works:** `the-core` stays a pure offline JSON router (it does not call `agy models` itself). Once family names are in `config/routing.local.json`, **the Assistant** (`src/adapters/agy-model-resolver.ts`) automatically matches new version numbers from `agy models` across releases, and Claude short aliases (`opus`/`sonnet`/`haiku`) follow the latest release automatically.

---

## Developer & Architecture Reference

- **9 core modules (`src/`):** `config/` (v3 routing schema + hot-reload), `circuit-breaker/` (3-state `CLOSED -> OPEN -> HALF_OPEN`), `router/` (16-dimension EN/VI NFC classifier + `workloadRole` + 0-token `Architect -> Worker` decomposition), `memory/` (Markdown SSOT + rebuildable `node:sqlite` FTS5 BM25 + project scoping + decay + locked lessons), `skill-loader/` (fail-closed `SKILL.md` gate), `handoff/` (compact CLI handoff JSON), `diagnostics/` (`selfcheck`, `insight`), `radar/` (read-only GitHub topic scan with untrusted-content sanitizer), `safety/` (`.env`/symlink/secret guards).
- **Config files:** `config/routing.example.json` (neutral test template), `config/routing.preset.agy-claude.example.json` (curated hybrid preset), `config/routing.specialty.example.json` (neutral role-based example), `config/routing.local.json` (your gitignored config).
- **Hard boundary:** No daemon, bot, cron, or HTTP server inside `src/` or `bin/`.
- **Verification:** `npm test`, `selfcheck --strict --json`, `learning sync --check --json`.

## License

MIT — see [LICENSE](./LICENSE).
