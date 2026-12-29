**Tiếng Việt** | [English](./README.md)

# the Core

**Sổ tay thông minh và bộ điều phối AI cục bộ trên chính máy bạn** — **0 thư viện npm bên ngoài** (Node.js 24+).

> **Hiểu nhanh trong 30 giây:** Hãy hình dung **the Core** gồm 2 trợ lý thầm lặng gói trong 1 thư mục:
> 1. **Người điều phối giao thông AI:** đọc yêu cầu của bạn, chuyển câu hỏi dễ sang model nhẹ/nhanh, việc khó sang model mạnh, và tạm nghỉ model nào đang bị giới hạn lượt dùng.
> 2. **Cuốn sổ tay kỹ thuật ngăn nắp:** lưu cách sửa các lỗi thật thành file Markdown dễ đọc, tách riêng theo từng dự án, khoá cứng bài học quan trọng để không bị ghi đè, và tự chặn lộ mật khẩu/token.

![Chức năng của the Core](./docs/images/core-architecture.svg)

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

Lệnh `test -f` giúp không ghi đè `routing.local.json` đã có. Các nhóm `claude-*` trong preset mặc định tắt ([chi tiết](#preset-phân-loại-sẵn-configroutingpresetagy-claudeexamplejson)). `route auto --dry-run` không ghi gì.

Muốn nhờ AI CLI (`agy`, `claude`, hoặc `codex`) làm hộ? Dán 1 prompt có sẵn trong [`docs/SETUP.vi.md`](./docs/SETUP.vi.md) ([English](./docs/SETUP.md)).

---

## Nó giúp bạn làm được gì?

- **Dùng tiết kiệm quota AI hơn:** tự phân loại việc dễ / khó (tiếng Việt lẫn tiếng Anh) không tốn token AI, và tách lỗi "gọi quá nhanh" (`429`) với "hết quota".
- **Không phải sửa lại lỗi cũ hai lần:** lưu bài học đã kiểm chứng thành file Markdown của riêng bạn, tìm kiếm, sao lưu hay mở đọc mà không cần công cụ này.
- **Không lẫn giữa các dự án:** bài học dự án A tách riêng dự án B; bài quan trọng khoá được, không bị ghi đè hay cũ dần.
- **An toàn mặc định:** chặn file `.env` chứa mật khẩu, chặn đường dẫn lạ và che token/secret trong kết quả.
- **Nhẹ và dễ kiểm tra:** chỉ dùng sẵn Node.js 24, không có web server, bot chat hay daemon chạy nền.
- **Dùng lẻ hay ghép Discord:** chạy trong terminal/editor, hoặc ghép **the Assistant** để điều khiển từ xa.

---

## Lệnh CLI

**Định tuyến và cấu hình**

```bash
node bin/the-core.ts config validate --json
node bin/the-core.ts route auto --prompt "..." [--min-tier <fast|low|medium|high>] [--escalate-ambiguous <fast|low|medium|high>] [--provider-headroom <cli=%,...>] [--dry-run] --json
node bin/the-core.ts route decompose --prompt "..." --json
```

**Bộ nhớ và bài học**

```bash
node bin/the-core.ts memory add --title "..." --content "..." --tags a,b --verified --json
node bin/the-core.ts memory search "stream-json" [--compact] [--max-chars <n>] --json
node bin/the-core.ts memory rebuild --json
node bin/the-core.ts memory maintain [--apply] [--stale-days <n>=180] --json  # gộp bài trùng, lưu kho bài cũ chưa xác minh (mặc định chỉ xem trước)
node bin/the-core.ts memory maintain --undo --json  # hoàn tác lần dọn gần nhất; bài đã đưa về sẽ không bị dọn lại
node bin/the-core.ts learning record --title "..." --content "..." --tags a,b --verified --json
node bin/the-core.ts learning lock <id> --json
node bin/the-core.ts learning locked --json
node bin/the-core.ts learning unlock <id> --confirm-unlock <id> --reason <text> --json
node bin/the-core.ts learning sync --check --json
```

**Skill và radar**

```bash
node bin/the-core.ts skills propose [--tag <tag>] [--dry-run] --json
node bin/the-core.ts radar config validate --json
node bin/the-core.ts radar scan [--dry-run] --json
```

**Kiểm tra và bàn giao**

```bash
node bin/the-core.ts selfcheck --strict --json
node bin/the-core.ts handoff [--query <text>] [--compact] --json
node bin/the-core.ts insight --json
npm test
```

`learning unlock` mặc định bị tắt: phải đặt `THE_CORE_ALLOW_UNLOCK=1` cho lệnh đó.

*(Khi ghép cặp với **the Assistant**, chính sách ghim model và ưu tiên capability đổi nóng trực tiếp trên Discord qua bảng `/model`.)*

---

## Giới hạn

- **Chỉ có giao diện chữ (CLI):** muốn bấm nút trên điện thoại thì ghép **the Assistant**.
- **Tự chuẩn bị Node 24 và AI CLI:** không kèm model hay credit miễn phí.
- **Bộ phân loại dùng quy tắc:** câu chữ lạ có thể lệch mức; ép lại bằng `--min-tier`, `--escalate-ambiguous` hoặc chỉ định tier.
- **Nên dọn định kỳ:** lưu trữ hoặc nâng cấp bài học cũ để kết quả tìm kiếm chuẩn hơn.

---

## Preset phân loại sẵn (`config/routing.preset.agy-claude.example.json`)

Copy thẳng file này sang `config/routing.local.json` thay vì tự điền từng model mẫu (các nhóm `claude-*` mặc định `disabled: true`, chỉ đổi sang `false` khi bật `CLAUDE_CLI_ENABLED=true`):

| Bậc tải | Thứ tự chính → dự phòng | Vai trò điển hình |
| --- | --- | --- |
| `high` | `neon-coding` → `orchestrator-neon` → `claude-opus` *(tùy chọn)* → `carbon-deep` → `orchestrator-carbon` → `claude-sonnet` *(tùy chọn)* | Code/kiến trúc 1 repo (`neon-coding`), `deep_audit` (`claude-opus`), `system_architect` (`carbon-deep` / `orchestrator-carbon`) |
| `medium` | `orchestrator-neon` → `claude-sonnet` *(tùy chọn)* → `neon-coding` → `light-ops` | Làm tính năng nhiều file & test |
| `low` | `light-ops` (`gemini-helium-medium`) → `claude-sonnet` *(tùy chọn)* → `fast-triage` | Sửa nhỏ, kiểm tra vận hành, chỉnh config |
| `fast` | `fast-triage` (`gemini-helium-low`) → `light-ops` → `claude-sonnet` *(tùy chọn, Haiku chỉ chạy khi Opus giao)* | Phân loại nhanh, nén log, tra cứu ngắn |

> **Chia việc theo quota còn lại:** thêm `--provider-headroom agy-cli=15,claude-cli=60` (phần trăm còn lại) vào lệnh `route` thì trong cùng một bậc tải, core cân cả độ hợp việc lẫn quota: CLI còn dưới 20% bị xếp cuối, còn lại CLI dư quota hơn được cộng điểm và thắng khi hòa điểm. Quota tính theo nấc 25% nên không nhảy qua lại giữa các CLI. **the Assistant** tự truyền số này; không truyền thì giữ đúng thứ tự trong bảng.

> **Cơ chế tự nhận diện & cập nhật version:** `the-core` là lõi JSON offline thuần túy (không tự gọi `agy models`). Sau khi có tên họ model trong `config/routing.local.json`, **the Assistant** (`src/adapters/agy-model-resolver.ts`) sẽ tự khớp version mới từ `agy models` qua từng đợt phát hành mà bạn không cần sửa JSON tay; riêng alias `opus`/`sonnet`/`haiku` của Claude CLI cũng tự bám bản mới nhất.

---

## Tham khảo kỹ thuật cho lập trình viên

- **9 module cốt lõi (`src/`):** `config/` (schema v3 + hot-reload), `circuit-breaker/` (3 trạng thái `CLOSED -> OPEN -> HALF_OPEN`), `router/` (phân loại 16 chiều EN/VI chuẩn hóa Unicode NFC + `workloadRole` + tách pha 0-token `Architect -> Worker`), `memory/` (Markdown SSOT + `node:sqlite` FTS5 BM25 rebuild được + tách `scope` + temporal decay + khoá bài học), `skill-loader/` (permission gate fail-closed cho `SKILL.md`), `handoff/` (gói bàn giao JSON ngắn gọn), `diagnostics/` (`selfcheck`, `insight`), `radar/` (quét repo chỉ-đọc kèm lọc prompt-injection/secret), `safety/` (chặn `.env`/symlink/rò rỉ secret).
- **File cấu hình:** `config/routing.example.json` (mẫu trung lập cho test), `config/routing.preset.agy-claude.example.json` (preset phân loại sẵn), `config/routing.specialty.example.json` (mẫu theo vai trò trung lập), `config/routing.local.json` (cấu hình cục bộ, gitignored).
- **Ranh giới sạch:** Không chứa daemon, bot, cron hay HTTP server trong `src/` hoặc `bin/`.
- **Kiểm chứng:** `npm test`, `selfcheck --strict --json`, `learning sync --check --json`.

## Giấy phép

MIT — xem [LICENSE](./LICENSE).
