---
id: "agy-usage-json-schema-remaining-fraction-reset-time"
title: "agy usage --json schema (remaining_fraction & reset_time)"
tags: ["agy", "usage", "quota", "schema"]
importance: 0.7
verified: true
status: "active"
source: "local"
createdAt: "2026-12-20T16:19:05.078Z"
updatedAt: "2026-12-20T16:19:05.078Z"
---

`agy usage --json` returns 4 quota buckets (`gemini-weekly`, `gemini-5h`, `3p-weekly`, `3p-5h`) at `command.data.groups[].buckets[]`, each with identifier `id`, remaining ratio `remaining_fraction` (scale `0..1`; multiply by `100` to convert to a percentage), and `reset_time` (ISO-8601 UTC timestamp, which may be omitted when `remaining_fraction` equals `1`).
