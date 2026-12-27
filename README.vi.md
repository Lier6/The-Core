**Tiếng Việt** | [English](./README.md)

# the Core

**Sổ tay thông minh và bộ điều phối AI cục bộ trên chính máy bạn** — **0 thư viện npm bên ngoài** (Node.js 24+).

> **Hiểu nhanh trong 30 giây:** Hãy hình dung **the Core** gồm 2 trợ lý thầm lặng gói trong 1 thư mục:
> 1. **Người điều phối giao thông AI:** đọc yêu cầu của bạn, chuyển câu hỏi dễ sang model nhẹ/nhanh, việc khó sang model mạnh, và tạm nghỉ model nào đang bị giới hạn lượt dùng.
> 2. **Cuốn sổ tay kỹ thuật ngăn nắp:** lưu cách sửa các lỗi thật thành file Markdown dễ đọc, tách riêng theo từng dự án, khoá cứng bài học quan trọng để không bị ghi đè, và tự chặn lộ mật khẩu/token.

![Chức năng của the Core](./docs/images/core-architecture.svg)

---

## Nó giúp bạn làm được gì?

- **Dùng tiết kiệm quota AI hơn:** Tự phân loại việc dễ / vừa / khó (cả tiếng Việt lẫn tiếng Anh) mà không tốn thêm token AI.
- **Không phải sửa lại lỗi cũ hai lần:** Lưu lại các bài học đã kiểm chứng dưới dạng file Markdown dễ tìm kiếm và cho phép khoá chặt bài học quan trọng.
- **An toàn mặc định:** Tự chặn đọc/ghi file `.env` chứa mật khẩu, chặn đường dẫn lạ và che bớt token/secret trong kết quả.
- **Dùng lẻ hay ghép cặp đều tiện:** Chạy gọn trong terminal/editor (không có dịch vụ chạy ngầm), hoặc ghép cùng **the Assistant** khi muốn điều khiển từ xa qua Discord.

---

## Ưu & Khuyết điểm (Dễ hiểu cho cả người không chuyên)

### Ưu điểm nổi bật
- **Không phụ thuộc thư viện ngoài:** Chỉ dùng sẵn Node.js 24 nên rất nhẹ, nhanh và dễ kiểm tra an toàn.
- **Tri thức nằm hoàn toàn trên máy bạn:** Bài học là file Markdown bình thường — mở đọc, sao lưu hay mang sang chỗ khác đều dễ.
- **Không bị lẫn giữa các dự án:** Bài học dự án A tách riêng với dự án B; bài học quan trọng có thể khoá cố định không bị cũ dần hay ghi đè.
- **Bảo vệ hạn mức tài khoản AI:** Tách riêng lỗi "nghỉ ngắn vì gọi nhanh" (`429`) với lỗi "hết quota" để tự hồi phục hợp lý.
- **Sạch sẽ, không phình to:** Không chứa bot chat, daemon chạy nền hay web server.

### Khuyết điểm / Đánh đổi thực tế
- **Cần thay tên model mẫu 1 lần:** Hãy copy `config/routing.example.json` sang `config/routing.local.json` và điền tên model thật trước khi chạy với AI CLI (có hình minh họa trong hướng dẫn cài đặt).
- **Dùng lẻ chỉ có giao diện chữ (CLI):** Muốn bấm nút và điều khiển trên điện thoại thì kết hợp thêm với **the Assistant**.
- **Tự chuẩn bị Node 24 và tài khoản AI:** Không tặng sẵn model hay credit miễn phí.
- **Bộ phân loại dùng quy tắc (heuristic):** Câu chữ quá lạ đôi khi có thể chọn lệch mức — có thể ép lại bằng `--min-tier`, `--escalate-ambiguous` hoặc chỉ định thẳng tier.
- **Nên dọn dẹp nhẹ định kỳ:** Thỉnh thoảng lưu trữ hoặc nâng cấp bài học cũ sẽ giúp kết quả tìm kiếm luôn chuẩn xác.

---

## Hướng dẫn cài đặt (Từng bước kèm hình minh họa)

Mời bạn xem mục hướng dẫn riêng dễ làm theo trong 5 phút:

- **Tiếng Việt:** [`docs/SETUP.vi.md`](./docs/SETUP.vi.md)
- **English:** [`docs/SETUP.md`](./docs/SETUP.md)

Có kèm hình minh họa kiến trúc và cách chuyển `config/routing.example.json` -> `config/routing.local.json`.

---

## Lệnh CLI nhanh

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

*(Khi ghép cặp với **the Assistant**, chính sách ghim model và ưu tiên capability đổi nóng trực tiếp trên Discord qua bảng `/model`.)*

---

## Tham khảo kỹ thuật cho lập trình viên

- **9 module cốt lõi (`src/`):** `config/` (schema v3 + hot-reload), `circuit-breaker/` (3 trạng thái `CLOSED -> OPEN -> HALF_OPEN`), `router/` (phân loại 16 chiều EN/VI chuẩn hóa Unicode NFC + `workloadRole` + tách pha 0-token `Architect -> Worker`), `memory/` (Markdown SSOT + `node:sqlite` FTS5 BM25 rebuild được + tách `scope` + temporal decay + khoá bài học), `skill-loader/` (permission gate fail-closed cho `SKILL.md`), `handoff/` (gói bàn giao JSON ngắn gọn), `diagnostics/` (`selfcheck`, `insight`), `radar/` (quét repo chỉ-đọc kèm lọc prompt-injection/secret), `safety/` (chặn `.env`/symlink/rò rỉ secret).
- **File cấu hình:** `config/routing.example.json` (mẫu trung lập), `config/routing.specialty.example.json` (mẫu theo vai trò), `config/routing.local.json` (cấu hình thật của bạn, gitignored).
- **Ranh giới sạch:** Không chứa daemon, bot, cron hay HTTP server trong `src/` hoặc `bin/`.
- **Kiểm chứng:** `npm test`, `selfcheck --strict --json`, `learning sync --check --json`.

## Giấy phép

MIT — xem [LICENSE](./LICENSE).
