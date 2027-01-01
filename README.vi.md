**Tiếng Việt** | [English](./README.md)

# the Core

**Sổ tay kỹ thuật cục bộ và bộ điều phối AI** — 0 thư viện npm bên ngoài (Node.js 24+).

Node.js 24+ · 0 npm dependencies · Giấy phép MIT · Đi kèm: [the Assistant](https://github.com/Lier6/The-Assistant/blob/main/README.vi.md)

[Bắt đầu nhanh](#bắt-đầu-nhanh) · [Tính năng](#nó-giúp-bạn-làm-được-gì) · [Lệnh CLI](#lệnh-cli) · [Preset định tuyến](#preset-định-tuyến-sẵn) · [Giới hạn](#giới-hạn) · [Kiến trúc](#tham-khảo-kỹ-thuật-cho-lập-trình-viên)

> **Hiểu nhanh trong 30 giây:** Hãy hình dung **the Core** gồm 2 trợ lý thầm lặng gói trong 1 thư mục:
> 1. **Người điều phối giao thông AI:** đọc yêu cầu của bạn, chuyển câu hỏi dễ sang model nhẹ/nhanh, việc khó sang model mạnh, và tạm nghỉ model nào đang bị giới hạn lượt dùng.
> 2. **Cuốn sổ tay kỹ thuật ngăn nắp:** lưu cách sửa các lỗi thật thành file Markdown dễ đọc, tách riêng theo từng dự án, khoá cứng bài học quan trọng để không bị ghi đè, và tự chặn lộ mật khẩu/token.

![Chức năng của the Core](./docs/images/core-architecture.svg)

---

## Nó giúp bạn làm được gì?

- **Dùng tiết kiệm quota AI hơn:** tự phân loại việc dễ / khó (tiếng Việt lẫn tiếng Anh) không tốn token AI, và tách lỗi "gọi quá nhanh" (`429`) với "hết quota".
- **Không phải sửa lại lỗi cũ hai lần:** lưu bài học đã kiểm chứng thành file Markdown của riêng bạn, tìm kiếm, sao lưu hay mở đọc mà không cần công cụ này.
- **Không lẫn giữa các dự án:** bài học dự án A tách riêng dự án B; bài quan trọng khoá được, không bị ghi đè hay cũ dần.
- **An toàn mặc định:** chặn file `.env` chứa mật khẩu, chặn đường dẫn lạ và che token/secret trong kết quả.
- **Nhẹ và dễ kiểm tra:** chỉ dùng sẵn Node.js 24, không có web server, bot chat hay daemon chạy nền.
- **Dùng lẻ hay ghép Discord:** chạy trong terminal/editor, hoặc ghép [the Assistant](https://github.com/Lier6/The-Assistant/blob/main/README.vi.md) để điều khiển từ xa.

---

## Bắt đầu nhanh

Cần Node.js 24+ và Git. Clone vào thư mục của bạn, ví dụ `~/apps` (không đặt vào `/opt`):

```bash
mkdir -p ~/apps && cd ~/apps
git clone https://github.com/Lier6/The-Core.git the-core
cd the-core
test -f config/routing.local.json || cp config/routing.preset.agy-claude.example.json config/routing.local.json
node bin/the-core.ts memory rebuild --json
node bin/the-core.ts route auto --prompt "sửa lỗi chính tả trong README" --dry-run --json
```

Lệnh `test -f` giúp không ghi đè `routing.local.json` đã có. Các nhóm tùy chọn `claude-*` và `codex` trong preset mặc định tắt ([chi tiết](#preset-định-tuyến-sẵn)). `route auto --dry-run` không ghi gì; chạy `node bin/the-core.ts selfcheck --strict --json && npm test` để kiểm chứng cài đặt.

Muốn nhờ AI CLI (`agy`, `claude`, hoặc `codex`) làm hộ? Dán 1 prompt có sẵn trong [`docs/SETUP.vi.md`](./docs/SETUP.vi.md) ([English](./docs/SETUP.md)).

---

## Lệnh CLI

**Lệnh dùng hằng ngày**

```bash
# Chọn bậc model cho tác vụ (tốn 0 token AI)
node bin/the-core.ts route auto --prompt "sửa lỗi chính tả trong README" --dry-run --json

# Tìm bài học đã lưu
node bin/the-core.ts memory search "stream-json" --compact --json

# Ghi lại bài học đã kiểm chứng
node bin/the-core.ts learning record --title "..." --content "..." --tags a,b --verified --json

# Xem trước việc gộp bài trùng và lưu kho bài cũ chưa xác minh (thêm --apply để ghi thật)
node bin/the-core.ts memory maintain --json

# Kiểm chứng cấu hình và chạy test
node bin/the-core.ts selfcheck --strict --json && npm test
```

<details>
<summary><b>Toàn bộ lệnh CLI</b></summary>

**Định tuyến và cấu hình**

```bash
node bin/the-core.ts config validate [--config <path>] --json
node bin/the-core.ts route <fast|low|medium|high> [--provider <p>] [--model <m>] [--provider-headroom <cli=%,...>] [--dry-run] --json
node bin/the-core.ts route auto --prompt "..." [--min-tier <fast|low|medium|high>] [--escalate-ambiguous <fast|low|medium|high>] [--provider-headroom <cli=%,...>] [--dry-run] --json
node bin/the-core.ts route decompose --prompt "..." --json
```

**Bộ nhớ và bài học**

```bash
node bin/the-core.ts memory add --title "..." --content "..." --tags a,b --verified --json
node bin/the-core.ts memory search "stream-json" [--limit <n>] [--include-archived] [--compact] [--max-chars <n>] --json
node bin/the-core.ts memory rebuild --json
node bin/the-core.ts memory maintain [--apply] [--stale-days <n>=180] --json  # mặc định chỉ xem trước nếu không có --apply
node bin/the-core.ts memory maintain --undo --json  # hoàn tác lần dọn gần nhất; bài đã đưa về sẽ không bị dọn lại
node bin/the-core.ts learning record --title "..." --content "..." --tags a,b --verified --json
node bin/the-core.ts learning lock <id> --json
node bin/the-core.ts learning locked [--limit <n>] --json
node bin/the-core.ts learning unlock <id> --confirm-unlock <id> --reason <text> --json
node bin/the-core.ts learning archive <id> --json
node bin/the-core.ts learning supersede <id> --by <replacement-id> --json
node bin/the-core.ts learning promote <id> --skill <slug> --json
node bin/the-core.ts learning sync [--check|--dry-run] --json
```

**Skill và radar**

```bash
node bin/the-core.ts skills list --json
node bin/the-core.ts skills propose [--tag <tag>] [--dry-run] --json
node bin/the-core.ts skills candidates [--status <pending|approved|rejected|all>] --json
node bin/the-core.ts skills approve <slug> [--by <actor>] [--note <text>] --json
node bin/the-core.ts skills reject <slug> [--by <actor>] [--note <text>] --json
node bin/the-core.ts radar config validate --json
node bin/the-core.ts radar scan [--dry-run] --json
```

`radar scan` xét repo viết bằng mọi ngôn ngữ (muốn giới hạn thì thêm `languages` vào profile) và tự lật tối đa 3 trang kết quả GitHub khi trang đầu không đủ repo mới.

Config radar có thêm hai tuỳ chọn, mặc định tắt: `"rankBy": "relevance"` xếp theo số chủ đề/từ khoá repo nhắc tới (tên, mô tả, topics) trước khi cắt kết quả; `"avoidTerms": [...]` loại repo nhắc tới các từ đó. Mỗi repo trả về có `createdAt`, `ownerType` và `fastStars` (tối đa 90 ngày tuổi, trung bình từ 100 sao/ngày; chỉ là ước lượng vì không có lịch sử sao).

Skill tự sinh có mô tả = chủ đề + tiêu đề bài học (tối đa 240 ký tự) và chỉ ghi ID bài học nguồn, không lặp tiêu đề. Đề xuất đang chờ được viết lại khi mô tả đổi; đã duyệt hoặc từ chối thì giữ nguyên.

**Kiểm tra và bàn giao**

```bash
node bin/the-core.ts selfcheck --strict --json
node bin/the-core.ts handoff [--query <text>] [--compact] [--max-chars <n>] --json
node bin/the-core.ts insight --json
npm test
```

</details>

`learning unlock` mặc định bị tắt: phải đặt `THE_CORE_ALLOW_UNLOCK=1` cho lệnh đó.

*(Khi ghép cặp với [the Assistant](https://github.com/Lier6/The-Assistant/blob/main/README.vi.md), chính sách ghim model và ưu tiên capability đổi nóng trực tiếp trên Discord qua bảng `/model`.)*

---

## Preset định tuyến sẵn

Copy thẳng `config/routing.preset.agy-claude.example.json` sang `config/routing.local.json` thay vì tự điền từng model mẫu. Các nhóm tùy chọn `claude-*` và `codex` mặc định `"disabled": true` — chỉ đổi `claude-*` sang `false` khi bật `CLAUDE_CLI_ENABLED=true`.

| Bậc tải | Các nhóm trong bậc | Vai trò điển hình |
| --- | --- | --- |
| `high` | `neon-coding`, `orchestrator-neon`, `claude-opus` *(tùy chọn)*, `carbon-deep`, `orchestrator-carbon`, `claude-sonnet` *(tùy chọn)* | Code/kiến trúc 1 repo (`neon-coding`), `deep_audit` (`claude-opus`), `system_architect` (`carbon-deep` / `orchestrator-carbon`) |
| `medium` | `orchestrator-neon`, `claude-sonnet` *(tùy chọn)*, `neon-coding`, `light-ops` | Làm tính năng nhiều file & test |
| `low` | `light-ops` (`gemini-helium-medium`), `claude-sonnet` *(tùy chọn)*, `fast-triage` | Sửa nhỏ, kiểm tra vận hành, chỉnh config |
| `fast` | `fast-triage` (`gemini-helium-low`), `light-ops`, `claude-sonnet` *(tùy chọn, Haiku chỉ chạy khi Opus giao)* | Phân loại nhanh, nén log, tra cứu ngắn |

- **Tự nhận diện & cập nhật version:** `the-core` là lõi JSON offline thuần túy (không tự gọi `agy models`). Sau khi có tên họ model trong `config/routing.local.json`, **the Assistant** (`src/adapters/agy-model-resolver.ts`) tự khớp version mới từ `agy models` qua từng đợt phát hành mà bạn không cần sửa JSON tay; riêng alias `opus`/`sonnet`/`haiku` của Claude CLI cũng tự bám bản mới nhất.

### Router chọn model thế nào?

Cột "Các nhóm trong bậc" **không phải** thứ tự ưu tiên cố định: nhóm đứng đầu không tự động được chọn. `route auto` làm lần lượt:

1. **Chọn bậc tải** từ nội dung yêu cầu. Yêu cầu viết lại, làm lại hoặc chuyển framework được xét theo đối tượng: cả hệ thống hay "toàn bộ module" là `high`, một module là `medium`, một hàm là `low` hoặc `medium`, câu chữ là việc nhẹ. Vế sau dấu phẩy, "và", "rồi", "then" hoặc "so" không nêu đối tượng thì dùng đối tượng của vế trước; phần sau "nhưng", "để", "đến khi", "until", "but", "so" không được tính vào phạm vi, kể cả đích chuyển đổi nêu ở đó ("viết lại hàm này để sau chuyển sang Go"); "đừng A hay B" từ chối cả hai (riêng "so rewrite…", "so please/let's/we should rewrite…" vẫn là một yêu cầu); đối tượng và phạm vi chỉ được tìm trong khoảng 400 ký tự sau mỗi động từ. `all`/`tất cả` chỉ tính là phạm vi toàn bộ khi đứng ngay sau động từ, ngay trước đối tượng được làm lại hoặc ở cuối vế ("xử lý tất cả đơn hàng" không tính). Câu nhờ viết một văn bản *về* đợt viết lại ("viết commit message cho đợt refactor hệ thống") và lệnh chạy lại bản build ("rebuild the app and redeploy") không tính là viết lại. Thiếu thông tin thì kết quả có `ambiguous: true`; riêng trường hợp thiếu đối tượng không hạ độ tin cậy khi yêu cầu đã được xếp `medium`/`high` vì lý do khác.
2. **Bỏ nhóm không dùng được:** đang tắt, đang tạm nghỉ vì hết lượt, hoặc bị loại bằng `--exclude-groups`. Cả bậc không còn nhóm nào mới sang bậc dự phòng (`fallbackTiers`).
3. **Chấm điểm độ hợp việc:** so `capabilities` của từng nhóm với loại việc (ví dụ rà soát bảo mật cần `audit`, làm tính năng cần `orchestrator`).
4. **Xét quota** nếu có `--provider-headroom <cli=phần trăm còn lại>`: trong cùng bậc, CLI còn dưới 20% bị xếp cuối; các CLI khác được cộng thêm điểm theo nấc 25% (CLI không khai báo tính là 50%).
5. **Hòa điểm** mới dùng thứ tự trong bảng (khi có quota thì ưu tiên CLI còn nhiều hơn trước).

Nếu bạn ép `--model` hoặc `--provider`, nhóm khớp được xét trước tất cả. **the Assistant** tự truyền số quota.

### 3 ví dụ chạy thật

Dùng preset này với `claude-opus` và `claude-sonnet` đã đổi sang `"disabled": false` trong `config/routing.local.json`. `--dry-run` không ghi gì.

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

| Yêu cầu | Bậc | Không có quota | Có quota |
| --- | --- | --- | --- |
| Viết lại toàn bộ module thanh toán | `high` | `carbon-deep`: hợp việc kiến trúc nhất, dù đứng thứ 4 | `agy` 15%, `claude` 60% → `claude-opus` |
| Thêm tính năng xuất CSV + test | `medium` | `orchestrator-neon` | `agy` 15%, `claude` 60% → `claude-sonnet` |
| Rà soát bảo mật toàn bộ hệ thống | `high` | `claude-opus`: hợp việc audit nhất, dù đứng thứ 3 | `agy` 80%, `claude` 30% → `carbon-deep` |

Xem trường `groupId`, `modelId` và `classification` trong JSON để biết kết quả và lý do.

---

## Giới hạn

- **Chỉ có giao diện chữ (CLI):** muốn bấm nút trên điện thoại thì ghép **the Assistant**.
- **Tự chuẩn bị Node 24 và AI CLI:** không kèm model hay credit miễn phí.
- **Bộ phân loại dùng quy tắc:** câu chữ lạ có thể lệch mức; ép lại bằng `--min-tier`, `--escalate-ambiguous` hoặc chỉ định tier.
- **Nên dọn định kỳ:** lưu trữ hoặc nâng cấp bài học cũ để kết quả tìm kiếm chuẩn hơn.

---

## Tham khảo kỹ thuật cho lập trình viên

**9 module cốt lõi (`src/`)**

| Module | Vai trò |
| --- | --- |
| `config/` | schema định tuyến v3 và hot-reload |
| `circuit-breaker/` | bộ ngắt mạch 3 trạng thái `CLOSED -> OPEN -> HALF_OPEN` (tách `429` và hết quota) |
| `router/` | phân loại 16 chiều EN/VI chuẩn hóa Unicode NFC, `workloadRole`, tách pha 0-token `Architect -> Worker` |
| `memory/` | Markdown SSOT, chỉ mục `node:sqlite` FTS5 BM25 rebuild được, tách `scope`, temporal decay, khoá bài học |
| `skill-loader/` | permission gate fail-closed cho `SKILL.md` |
| `handoff/` | gói bàn giao CLI JSON ngắn gọn |
| `diagnostics/` | báo cáo sức khỏe & sử dụng (`selfcheck`, `insight`) |
| `radar/` | quét repo GitHub chỉ-đọc kèm lọc prompt-injection/secret |
| `safety/` | chốt chặn `.env`, symlink và rò rỉ secret |

- **File cấu hình:** `config/routing.example.json` (mẫu trung lập cho test), `config/routing.preset.agy-claude.example.json` (preset phân loại sẵn), `config/routing.specialty.example.json` (mẫu theo vai trò trung lập), `config/routing.local.json` (cấu hình cục bộ, gitignored).
- **Ranh giới sạch:** không chứa daemon, bot, cron hay HTTP server trong `src/` hoặc `bin/`.
- **Kiểm chứng:** `npm test`, `node bin/the-core.ts selfcheck --strict --json`, `node bin/the-core.ts learning sync --check --json`.

## Giấy phép

MIT — xem [LICENSE](./LICENSE).
