---
id: "agy-cli-stdin-and-effort-normalization"
title: "Normalize agy CLI stream-json stdin and suffixed model effort"
tags: ["agy-cli", "stream-json", "effort", "stdin"]
importance: 1
verified: true
source: "local"
createdAt: "2026-12-13T06:23:27.734Z"
updatedAt: "2026-12-13T06:23:27.734Z"
---

## Problem
agy.exe -p rejects raw text stdin and conflicts when --effort mismatches suffixed --model IDs

## Root Cause
agy v1.5.20 requires stream-json NDJSON user events on stdin and embeds effort in model IDs (-low/-medium/-high/-xhigh)

## Fix Pattern
Always pass --input-format stream-json --output-format stream-json -p=, send {"event":"user","message":{"content":...}} over stdin, and omit --effort when modelId has an effort suffix

## Verification
- Command: `npm test`
- Exit code: 0
- Verified at: 2026-12-13T06:23:27.734Z
