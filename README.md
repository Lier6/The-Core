[Tiếng Việt](./README.vi.md) | **English**

# the Core

**A smart notebook and AI traffic controller that runs on your own computer** — **zero external packages** (`0` npm dependencies, Node.js 24+).

> **Understand it in 30 seconds:** Think of **the Core** as two quiet helpers living in one folder:
> 1. **A traffic controller** that reads your task, sends easy questions to fast/light AI models, sends hard problems to stronger ones, and temporarily pauses any model that hits rate limits.
> 2. **An organized engineering notebook** that saves solutions to real bugs as plain Markdown files, separates notes by project, locks important lessons so nothing overwrites them, and blocks password/secret leaks automatically.

![What the Core does](./docs/images/core-architecture.svg)

---

## What It Helps You Do

- **Stretch your AI quota further:** Automatically sorts simple vs. complex prompts (in English and Vietnamese) without spending extra AI tokens.
- **Stop solving the same bug twice:** Saves verified fixes as readable Markdown files you can search instantly, and lets you lock critical lessons permanently.
- **Keep secrets safe by default:** Blocks reading/writing `.env` password files, rejects unsafe folder links, and hides tokens/keys before printing outputs.
- **Use alone or pair with Discord:** Runs quietly inside your terminal/editor with zero background servers — or connects to **the Assistant** when you want remote Discord control.

---

## Pros & Cons

### What You'll Love (Pros)
- **Zero extra dependencies:** Pure Node.js 24 built-ins — tiny, fast, and easy to audit.
- **You own your memory:** Lessons are plain Markdown files sitting on your drive — easy to read, edit, search, or back up even without this tool.
- **Keeps projects neatly separated:** Lessons from Project A won't pollute Project B, and critical notes can be locked against edits or aging.
- **Protects your AI limits:** Separates brief "slow down" (`429`) pauses from longer "quota used up" lockouts so it bounces back gracefully.
- **No background clutter:** Zero web servers, chat bots, or background daemons live in this repo.

### Honest Trade-Offs (Cons)
- **Needs placeholder model names replaced once:** Before connecting to real AI CLIs, copy `config/routing.example.json` to `config/routing.local.json` and fill in your real model names (see our visual guide).
- **Text/CLI only by itself:** It has no buttons, chat window, or desktop GUI unless paired with **the Assistant**.
- **Bring your own Node 24 & AI CLIs:** Ships no built-in AI models or free credits.
- **Smart router uses pattern rules:** Unusual wording can occasionally land on the wrong tier — override anytime with `--min-tier`, `--escalate-ambiguous`, or an explicit tier.
- **Periodic tidying helps:** Archiving or promoting old lessons keeps search results sharp as your notebook grows.

---

## Setup Guide (AI-Assisted, Zero `/opt` Friction)

- **English:** [`docs/SETUP.md`](./docs/SETUP.md)
- **Tiếng Việt:** [`docs/SETUP.vi.md`](./docs/SETUP.vi.md)

Clone into `~/apps` (never `/opt`), then paste **one prompt** into your existing AI CLI (`agy`, `claude`, or `codex`) to replace placeholder names in `config/routing.local.json`, rebuild the search index, and run checks automatically.

---

## Quick CLI Reference

```bash
node bin/the-core.ts config validate --json
node bin/the-core.ts route auto --prompt "..." [--min-tier <fast|low|medium|high>] [--escalate-ambiguous <fast|low|medium|high>] [--dry-run] --json
node bin/the-core.ts route decompose --prompt "..." --json
node bin/the-core.ts memory add --title "..." --content "..." --tags a,b --verified --json
node bin/the-core.ts memory search "stream-json" [--compact] [--max-chars <n>] --json
node bin/the-core.ts memory rebuild --json
node bin/the-core.ts learning record --title "..." --content "..." --tags a,b --verified --json
node bin/the-core.ts learning lock <id> --json
node bin/the-core.ts learning locked --json
node bin/the-core.ts learning unlock <id> --confirm-unlock <id> --reason <text> --json
node bin/the-core.ts learning sync --check --json
node bin/the-core.ts skills propose [--tag <tag>] [--dry-run] --json
node bin/the-core.ts selfcheck --strict --json
node bin/the-core.ts insight --json
npm test
```

*(When paired with **the Assistant**, routing policies such as flexible/strict model pinning and tier/capability priority can be toggled live in Discord via `/model`.)*

---

## Developer & Architecture Reference

- **9 core modules (`src/`):** `config/` (v3 routing schema + hot-reload), `circuit-breaker/` (3-state `CLOSED -> OPEN -> HALF_OPEN`), `router/` (16-dimension EN/VI NFC classifier + `workloadRole` + 0-token `Architect -> Worker` decomposition), `memory/` (Markdown SSOT + rebuildable `node:sqlite` FTS5 BM25 + project scoping + decay + locked lessons), `skill-loader/` (fail-closed `SKILL.md` gate), `handoff/` (compact CLI handoff JSON), `diagnostics/` (`selfcheck`, `insight`), `radar/` (read-only GitHub topic scan with untrusted-content sanitizer), `safety/` (`.env`/symlink/secret guards).
- **Config files:** `config/routing.example.json` (neutral template), `config/routing.specialty.example.json` (role-based example), `config/routing.local.json` (your gitignored real models).
- **Hard boundary:** No daemon, bot, cron, or HTTP server inside `src/` or `bin/`.
- **Verification:** `npm test`, `selfcheck --strict --json`, `learning sync --check --json`.

## License

MIT — see [LICENSE](./LICENSE).
