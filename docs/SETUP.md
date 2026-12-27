# Illustrated Setup Guide — the Core (Standalone)

You can use **the Core** on its own inside any terminal or code editor — no Discord bot, no server, and no external npm packages required.

![What the Core does](./images/core-architecture.svg)

---

## Step 0 — What You Need

- [ ] **Node.js 24 or newer** (`node -v`).
- [ ] **Git** (`git --version`).
- [ ] *(Optional)* An AI CLI (`agy`, `claude`, or `codex`) if you want to pair **the Core** with real model lists.

---

## Step 1 — Clone & Verify

```bash
git clone https://github.com/Lier6/The-Core.git the-core
cd the-core
npm test
```

There is **no** `npm install` step because **the Core** has `0` dependencies.

---

## Step 2 — Replace Placeholder Model Names (`config/routing.local.json`)

![Replace placeholder model names with real models](./images/model-mapping.svg)

The included `config/routing.example.json` uses neutral labels (`heavy-high`, `heavy-medium`, `light-low`, `fast-low`). Copy it to a local private file before plugging in real model names:

```bash
cp config/routing.example.json config/routing.local.json
```

If you use `agy`, list your real model names with:

```bash
agy models
```

Update `models` and `defaultModel` inside `config/routing.local.json` with those real names (it is gitignored so your personal setup stays local). Optional `claude` and `codex` groups are already scaffolded with `"disabled": true` — remove that flag when you want to enable them.

---

## Step 3 — Build Search Index & Run Self-Check

```bash
node bin/the-core.ts memory rebuild --json
node bin/the-core.ts selfcheck --strict --json
```

A healthy setup reports `"ok": true` and `"error": 0`.

---

## Step 4 — Try 4 Everyday Commands

```bash
# 1. Ask which model tier fits a task (0 AI tokens used)
node bin/the-core.ts route auto --prompt "Fix a typo in README" --json

# 2. Save a verified lesson to your Markdown notebook
node bin/the-core.ts learning record --title "Port conflict fix" --content "Free port 3000 before starting dev server" --tags dev,ports --verified --json

# 3. Search past lessons instantly
node bin/the-core.ts memory search "port conflict" --json

# 4. Lock a critical lesson so nothing can overwrite or decay it
node bin/the-core.ts learning lock port-conflict-fix --json
```

---

## Step 5 — Connect to `the Assistant` (Optional)

Want to control everything from Discord on your phone? Follow the companion guide in `the-assistant` (`docs/SETUP.md`) and point these three variables at your `the-core` folder:

```env
THE_CORE_BIN=node
THE_CORE_ENTRY=/opt/the-core/bin/the-core.ts
THE_CORE_ROOT=/opt/the-core
```

---

## Troubleshooting

| Problem | Fix |
| --- | --- |
| Syntax or `node:sqlite` error | Upgrade to Node.js 24 LTS+ (`node -v`). |
| `selfcheck` reports stale memory index | Run `node bin/the-core.ts memory rebuild --json`. |
| `learning unlock` is refused | Intentional safety lock. Unlocking requires `THE_CORE_ALLOW_UNLOCK=1` plus `--confirm-unlock <id>` and `--reason "<why>"`. |
| Wrong tier picked for unusual phrasing | Pass `--min-tier medium` or `--escalate-ambiguous medium` to `route auto`. |
