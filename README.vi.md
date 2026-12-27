**Tiếng Việt** | [English](./README.md)

# the Core

**the Core** là khung lõi CLI JSON cục bộ không phụ thuộc npm (**Node.js native `>=24`**, `node:sqlite`, TypeScript strip-types, **0 npm dependency**) dành cho **bộ nhớ kỹ thuật tự học**, **định tuyến model động**, **circuit breaker bảo vệ quota/429**, **tạo skill ứng viên** và **chốt chặn an toàn fail-closed**. Có thể dùng độc lập hoặc ghép cặp với **the Assistant** (`bin/the-assistant.ts`) theo mô hình **2 repo MIT độc lập**.

- CLI entrypoint: `bin/the-core.ts` (package: `the-core`)
- Bộ điều phối đi kèm: **the Assistant** (`bin/the-assistant.ts`, package: `the-assistant`)

## Cài đặt nhanh & Tùy chọn định tuyến

Cấu hình ưu tiên capability trong `config/routing.local.json` (`routing.capabilityMode`), biến môi trường `THE_CORE_CAPABILITY_MODE`, hoặc truyền cờ CLI trực tiếp:

| Tùy chọn | Giá trị | Ý nghĩa |
| --- | --- | --- |
| `capabilityMode` (`THE_CORE_CAPABILITY_MODE`, `--capability-mode`) | `tier_first` *(mặc định)* | Giữ nguyên thứ tự bậc tải (`tIdx`) trước capability; chỉ lọc capability khi truyền `--capabilities` tường minh (không tự suy luận ở `route auto`). |
| | `capability_first` | Ưu tiên nhóm khớp capability trước thứ tự bậc tải và tự suy luận `reasoning`/`code` ở `route auto`. |
| `--dry-run` | boolean flag | Xem trước quyết định định tuyến mà không tiêu hao slot probe `HALF_OPEN` của circuit breaker. |

> Khi ghép cặp với **the Assistant**, cả chính sách **model ghim** và **capability mode** đều chỉnh được trong `.env` lúc cài đặt hoặc đổi trực tiếp trên Discord bằng `/setting`.

## Thế mạnh tự học & kỹ nghệ tri thức

**the Core** chuyển hóa kinh nghiệm sửa lỗi và khảo sát repo hàng ngày thành tri thức bền vững, dễ kiểm toán mà không cần framework hay database bên ngoài:

- **Markdown SSOT + Tìm kiếm FTS5 rebuild được:** Bài học lưu dạng Markdown thuần (`data/memory/<id>.md`) kèm điểm quan trọng, **phân tách phạm vi `scope`** (`global` hoặc `project:<slug>`), **temporal decay** (tự giảm nhẹ trọng số theo thời gian) và **reinforcement** (tăng điểm khi tái xác thực), lập chỉ mục `node:sqlite` FTS5 (BM25) có escape an toàn cùng fallback SQL `LIKE`. Chỉ mục SQLite rebuild được 100% từ Markdown.
- **Kiến trúc Dual-Memory:** **the Core** chỉ giữ tri thức kỹ thuật/code đã kiểm chứng (tách theo project để `skills propose` không gom nhầm xuyên repo). Khi ghép với **the Assistant**, thói quen cá nhân, `MEMORY.md` và tìm kiếm hội thoại cũ (FTS5 recall) nằm hoàn toàn riêng ở **the Assistant** (`~/.the-assistant/`).
- **Vòng đời bài học rõ ràng & Khoá bài học:** Trạng thái `active`, `archived`, `superseded`, `promoted_to_skill` — không bao giờ xóa cứng âm thầm. `learning lock <id>` chuyển bài học quan trọng sang `data/memory/locked/` (`locked: true`, miễn temporal decay, cảnh báo file trùng bị che trong `selfcheck`/`insight`), liệt kê qua `learning locked`, và mở khoá fail-closed chỉ khi bật rõ `THE_CORE_ALLOW_UNLOCK=1` kèm `--confirm-unlock <id>` và `--reason`.
- **Quy trình đề xuất Skill Candidate:** Gom các bài học active đã xác thực thành bản nháp `SKILL.md` (`skills propose`), theo dõi duyệt (`pending` / `approved` / `rejected`) kèm permission gate nghiêm ngặt.
- **Trích xuất Hot-Repo Radar:** Quét chỉ-đọc các chủ đề mã nguồn mở cấu hình sẵn, khử độc nội dung README không tin cậy (chặn prompt injection/lộ secret) và xuất ứng viên học tập có cấu trúc.
- **Phân bậc tải 16 chiều, Chọn model dự phòng & Chia bậc tải:** Chấm điểm prompt EN/VI trên 16 chiều định sẵn (`loadLevel: NHE | VUA | NANG`, `category`), ánh xạ bậc tải (`fast` / `low` / `medium` / `high`) sang nhóm model kèm dự phòng nội nhóm (`excludeModels`, `requiredCapabilities`, `fallbackCandidates`), lập kế hoạch tách pha `Architect -> Worker` 0-token (`route decompose`), và bảo vệ tài khoản bằng circuit breaker `CLOSED -> OPEN -> HALF_OPEN` tách riêng cooldown ngắn `429` với khóa dài `quota_exhausted`.

## Ưu điểm & Khuyết điểm của combo `the Core` + `the Assistant`

### Ưu điểm
- **0 npm dependency trên Node.js >=24:** Runtime native (`node:sqlite`, TS strip-types) giảm tối đa bề mặt tấn công, chạy mượt trên Linux server / homelab / VPS cấu hình vừa phải.
- **Vòng lặp tự học tích lũy & Dual-Memory:** Kết hợp bài học Markdown có `scope` theo project, temporal decay/reinforcement, FTS5 BM25 (tách biệt với `MEMORY.md`/`/recall` cá nhân ở **the Assistant**), dynamic skill qua duyệt tay và radar khảo sát repo hai lớp sandbox.
- **Dùng lẻ hoặc ghép cặp linh hoạt:** **the Core** không chứa daemon nền, chat bot, cron hay HTTP proxy/gateway — có thể dùng độc lập trong terminal/IDE hoặc ghép **the Assistant** để điều phối Discord HITL outbound-only (không mở port public; Fleet opt-in chỉ bind cục bộ/mạng riêng kèm token).
- **An toàn fail-closed, chia bậc tải & bảo vệ quota:** Chặn ghi đè `.env`/secret, symlink thoát biên và rò rỉ dữ liệu nhạy cảm; định tuyến 16 chiều (`tier_first`/`capability_first`), chia pha 0-token `Architect -> Worker` và tách riêng lỗi `429` tạm thời với cạn quota tài khoản.
- **Tách bạch 2 repo MIT:** **the Assistant** chỉ gọi **the Core** qua CLI `--json`, không import nội bộ.

### Khuyết điểm / Đánh đổi
- **Chưa có GUI xem diff trực quan:** Khi ghép **the Assistant**, review diff diễn ra qua Discord thread, `/worktree action:inspect` hoặc terminal thay vì trình soạn thảo desktop.
- **Cần Node.js >=24 & CLI tự trang bị:** **the Core** không kèm SDK hay inference host; muốn chạy tự động đầy đủ cần CLI bên ngoài (`agy`, tùy chọn `claude`/`codex`) và tài khoản/API key riêng, kèm kiểm tra smoke định kỳ khi upstream đổi flag.
- **Thiết lập ban đầu cho điều phối từ xa:** Dùng lẻ **the Core** rất nhanh, nhưng bật **the Assistant** từ xa đòi hỏi bot/guild Discord, allowlist user ID, harden systemd/env (và cấu hình thêm agent/token nếu bật Fleet).
- **Tối ưu cho 1 người / nhóm nhỏ:** Dùng Markdown + SQLite cục bộ, không hướng tới dịch vụ cloud đa người thuê hay pipeline no-code.
- **Bộ nhớ vẫn cần kỷ luật bảo trì:** Dù `scope` theo project, Dual-Memory và temporal decay đã giảm đáng kể nhiễu xuyên dự án, vẫn cần định kỳ `archive` / `supersede` / `promote` bài học và giữ `MEMORY.md` gọn nhẹ.
- **Định tuyến heuristic:** Bậc tải và `workloadRole` suy ra từ regex EN/VI (đã chuẩn hóa Unicode NFC); cách diễn đạt lạ vẫn có thể chọn sai, nên khi quan trọng hãy ép bằng `--min-tier`, `--escalate-ambiguous` hoặc chỉ định thẳng tier.
- **Bài học đã khoá mặc định bất biến:** Sau khi khoá (`learning lock <id>`), mọi thao tác sửa/`archive`/`supersede`/`promote` đều bị chặn fail-closed cho tới khi mở khoá tường minh (`THE_CORE_ALLOW_UNLOCK=1`).

## Ranh giới 3 lớp

```mermaid
flowchart LR
    U["IDE / Terminal / Người vận hành"] --> C["the Core (bin/the-core.ts — JSON CLI)"]
    A["the Assistant (bin/the-assistant.ts — tùy chọn)"] -->|"CLI --json (không import nội bộ)"| C
    C --> M["data/memory/*.md + node:sqlite FTS5"]
    C --> B["Dynamic Router + Circuit Breaker"]
    C --> S["Skill Loader + Candidates + Radar"]
```

Không dựng daemon nền, chat bot, cron hay HTTP proxy/gateway bên trong `src/` hoặc `bin/`.

## 9 module cốt lõi (`src/`)

- **`src/config/`** — Schema & validator định tuyến động 2 tầng (`fast`, `low`, `medium`, `high` → nhóm model trong JSON config) + **atomic fail-safe hot-reload** (`RoutingConfigStore`). Không hardcode tên model trong mã logic.
- **`src/circuit-breaker/`** — State machine 3 trạng thái (`CLOSED` → `OPEN` → `HALF_OPEN`) theo từng nhóm model; tách riêng `429 rate-limit` và `quota_exhausted`, lưu bền vững qua `node:sqlite`.
- **`src/router/`** — `DynamicRouter` nhận bậc tải (`fast | low | medium | high`), kết hợp bộ phân loại 16 chiều EN/VI (`classifyPromptTier`), chọn model theo năng lực & dự phòng nội nhóm (`requiredCapabilities`, `excludeModels`, `fallbackCandidates`), và chia bậc tải 0-token (`planLoadDecomposition`).
- **`src/memory/`** — Bài học Markdown SSOT (`data/memory/<id>.md`) + chỉ mục `node:sqlite` FTS5 (BM25) có thể rebuild 100%, kèm fallback SQL `LIKE` và chấm điểm quan trọng (`0..1`).
- **`src/skill-loader/`** — Quét/nạp `SKILL.md` và `AGENTS.md` 0-dependency kèm **permission gate fail-closed** (chặn đường dẫn nhạy cảm, symlink thoát root, lỗi quyền đọc, secret leak; mở rộng tường minh qua `config/routing.local.json` `skills.allowedDirs` hoặc `THE_CORE_SKILL_ALLOWED_DIRS`).
- **`src/handoff/`** — Tổng hợp gói bàn giao ngắn gọn (Git, định tuyến, bộ nhớ, skill) để gọi trực tiếp qua CLI `handoff --json`.
- **`src/diagnostics/`** — Chẩn đoán chỉ-đọc `selfcheck` và `insight`.
- **`src/radar/`** — Khảo sát hot repo qua GitHub API (`radar config validate` / `radar scan`): nội dung repo được xem là không tin cậy (lọc mẫu prompt-injection/secret), lưu trạng thái đã xem tại `data/radar/seen.json` để tránh lặp.
- **`src/safety/`** — Chặn ghi đè `.env`, `.env.*`, `*.env` (chỉ mở `*.env.example/sample/template`), kiểm tra biên đường dẫn và ẩn secret/token/`USER_HOME`.

## Định tuyến 2 chiều: bậc tải × `workloadRole`

`route auto` trả thêm `workloadRole` (`system_architect`, `deep_architect`, `deep_audit`, `agentic_coding`, `ops_diagnostic`, `targeted_edit`, `fast_triage`) và `preferredCapabilities` để ưu tiên nhóm model phù hợp trong cùng bậc tải. Có thể ép bằng `--preferred-capabilities a,b`. Mẫu cấu hình theo chuyên môn: `config/routing.specialty.example.json` (các nhóm `claude`/`codex` mặc định tắt; cần thay tên model trong `config/routing.local.json`).

Prompt được chuẩn hóa Unicode NFC (nhất quán cả tiếng Việt từ macOS/iOS) và mở rộng nhận diện stack trace/mã lỗi lẫn sửa code nhỏ; khi thiếu tín hiệu hoặc gần ngưỡng, kết quả trả `ambiguous: true` với `confidence` hạ thấp, prompt dài không khớp tín hiệu được nâng lên `low`, và `route auto` hỗ trợ `--min-tier` / `--escalate-ambiguous`.

## Cấu hình mẫu

- `config/routing.example.json`: khai báo nhóm bậc tải trung lập (`heavy-high`, `heavy-medium`, `light-low`, `fast-low`) theo `loadTier` (`fast`/`light`/`heavy`) × `reasoning` (`low`/`medium`/`high`), tách riêng primary cho từng tier (`sharedPrimaryTiers: []`), hỗ trợ `disabled: true`, kèm khung cấu hình mở rộng `claude` và `codex` (mặc định `disabled: true`, không kèm SDK/HTTP driver). Override cục bộ đặt tại `config/routing.local.json` (đã có trong `.gitignore`).

## Lệnh CLI nhanh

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

## Giấy phép

MIT — xem [LICENSE](./LICENSE).
