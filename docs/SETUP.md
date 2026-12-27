# Setup Guide — the Core (Standalone)

Use **the Core** on its own inside any terminal or code editor — no Discord bot, no background daemon, and **0 npm dependencies**.

![What the Core does](./images/core-architecture.svg)

---

## Step 0 — Prerequisites

- [ ] **Node.js 24 or newer** (`node -v`).
- [ ] **Git** (`git --version`).
- [ ] An AI CLI (`agy`, `claude`, or `codex`) if you want to map real model lists.

---

## Step 1 — Clone Into Your User Folder (`~/apps`)

```bash
mkdir -p ~/apps && cd ~/apps
git clone https://github.com/Lier6/The-Core.git the-core
```

> Keep the repo in a normal user-owned folder like `~/apps` (not `/opt`) so you and your AI CLI never hit `Permission denied` or root-ownership loops.

---

## Step 2 — Let Your AI Configure It (Recommended)

![Ready-made routing preset and automatic model version matching](./images/model-mapping.svg)

`the-core` stays a pure offline JSON router (it does not call `agy models` itself). Copy the curated preset `config/routing.preset.agy-claude.example.json` straight to `config/routing.local.json` (`neon-coding`, `orchestrator-neon`, `carbon-deep`, `orchestrator-carbon`, `light-ops`, `fast-triage`, plus opt-in `claude-opus`/`claude-sonnet`). When paired with **the Assistant**, new model versions from `agy models` auto-match across releases without manual edits.

Open your AI CLI inside `~/apps/the-core` and paste:

```text
Configure this the-core repo for my account:
1. Verify node -v (>= 24).
2. Run `agy models` (and check if `claude` / `codex` are installed).
3. Copy `config/routing.preset.agy-claude.example.json` to `config/routing.local.json` and adjust only if my account lists different model names. Only set `claude-opus` / `claude-sonnet` to `"disabled": false` if I use Claude CLI.
4. Run `node bin/the-core.ts memory rebuild --json`, `node bin/the-core.ts selfcheck --strict --json`, and `npm test`.
5. Never read, print, or modify real `.env` files or secrets, and do not run `sudo`.
```

<details>
<summary>Prefer running commands manually?</summary>

```bash
cd ~/apps/the-core
cp config/routing.preset.agy-claude.example.json config/routing.local.json
node bin/the-core.ts memory rebuild --json
node bin/the-core.ts selfcheck --strict --json
npm test
```

</details>

---

## Step 3 — Try 4 Everyday Commands

```bash
# 1. Pick the right model tier for a task (0 AI tokens used)
node bin/the-core.ts route auto --prompt "Fix a typo in README" --json

# 2. Save a verified lesson to your Markdown notebook
node bin/the-core.ts learning record --title "Port conflict fix" --content "Free port 3000 before starting dev server" --tags dev,ports --verified --json

# 3. Search past lessons instantly
node bin/the-core.ts memory search "port conflict" --json

# 4. Lock a critical lesson against edits or aging
node bin/the-core.ts learning lock port-conflict-fix --json
```

---

## Step 4 — Pair With `the Assistant` (Optional)

Want Discord remote control + approval cards? Follow `the-assistant/docs/SETUP.md` — its one-shot `deploy/install-linux.sh` automatically syncs `the-core` from `~/apps/the-core` into `/opt/the-core` without touching your git repo.

---

## Troubleshooting

| Problem | Fix |
| --- | --- |
| Syntax or `node:sqlite` error | Upgrade to Node.js 24 LTS+ (`node -v`). |
| `selfcheck` reports stale memory index | Run `node bin/the-core.ts memory rebuild --json`. |
| `learning unlock` is refused | Intentional safety lock. Unlocking requires `THE_CORE_ALLOW_UNLOCK=1` plus `--confirm-unlock <id>` and `--reason "<why>"`. |
| Wrong tier picked for unusual phrasing | Pass `--min-tier medium` or `--escalate-ambiguous medium` to `route auto`. |
