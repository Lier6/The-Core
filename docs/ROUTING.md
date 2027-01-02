# How the router picks a model

[Tiếng Việt](./ROUTING.vi.md) | **English** · [Back to README](../README.md)

The tier table is in the [README](../README.md#curated-routing-preset).

The "Groups in the tier" column is **not** a fixed priority: the first group is not picked automatically. `route auto` does this in order:

1. **Picks the load tier** from the prompt. Requests to rewrite, redo or switch framework are sized by what is being redone: a whole system or "the whole module" is `high`, one module is `medium`, one function is `low` or `medium`, rewording text is light work. A clause after a comma, "and", "then", "rồi" or "so" that names nothing takes the object of the one before; whatever follows "but", "until", "so", "nhưng", "để" or "đến khi" does not count toward the scope, including a port target named there ("so it is easy to port to Python"); a refusal such as "đừng A hay B" ("don't A or B") covers both verbs ("so rewrite…" and "so please/let's/we should rewrite…" are still requests); the object and scope are looked for within about 400 characters after each verb. `all`/`tất cả` count as whole scope only right after the verb, right before the thing being redone, or at the end of a clause ("handles all requests" does not). Asking for a text *about* a rewrite ("write a commit message for the system refactor") or running a build again ("rebuild the app and redeploy") does not count as a rewrite. With too little to go on, the result says `ambiguous: true`; a missing object alone does not lower confidence when the request is already `medium` or `high` for another reason.
2. **Drops unusable groups:** disabled, cooling down after running out of quota, or listed in `--exclude-groups`. Only when a tier has no usable group does it move to the fallback tiers (`fallbackTiers`).
3. **Scores task fit:** each group's `capabilities` against the kind of work (a security review wants `audit`, a feature wants `orchestrator`).
4. **Weighs quota** when you pass `--provider-headroom <cli=percent left>`: within a tier, a CLI below 20% goes last; the others get a bonus in 25% steps (an unlisted CLI counts as 50%).
5. **Breaks ties** with the table order (with quota given, the CLI with more left comes first).

Forcing `--model` or `--provider` puts matching groups ahead of everything. **the Assistant** passes the quota figures for you.

## 3 real examples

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
