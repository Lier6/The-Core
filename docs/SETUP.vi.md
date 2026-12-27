# Hướng Dẫn Cài Đặt — the Core (Dùng Độc Lập)

Dùng riêng **the Core** ngay trong terminal hoặc trình soạn code — không cần bot Discord, không cần daemon chạy nền và **0 thư viện npm**.

![Chức năng của the Core](./images/core-architecture.svg)

---

## Bước 0 — Chuẩn bị

- [ ] **Node.js 24 trở lên** (`node -v`).
- [ ] **Git** (`git --version`).
- [ ] AI CLI (`agy`, `claude`, hoặc `codex`) nếu muốn điền danh sách model thật.

---

## Bước 1 — Clone vào thư mục user (`~/apps`)

```bash
mkdir -p ~/apps && cd ~/apps
git clone https://github.com/Lier6/The-Core.git the-core
```

> Đặt repo trong thư mục thuộc quyền user như `~/apps` (không đặt trực tiếp ở `/opt`) để tránh lỗi `Permission denied` và không bị khóa quyền `root`.

---

## Bước 2 — Nhờ AI tự cấu hình (Khuyến nghị)

![Preset phân loại sẵn và cơ chế tự khớp version model](./images/model-mapping.svg)

`the-core` là lõi JSON offline thuần túy (không tự gọi `agy models`). Copy thẳng preset phân loại sẵn `config/routing.preset.agy-claude.example.json` sang `config/routing.local.json` (`neon-coding`, `orchestrator-neon`, `carbon-deep`, `orchestrator-carbon`, `light-ops`, `fast-triage`, kèm tùy chọn `claude-opus`/`claude-sonnet`). Khi ghép cặp với **the Assistant**, version model mới từ `agy models` được tự khớp qua từng đợt update.

Mở AI CLI ngay trong `~/apps/the-core` và dán prompt này:

```text
Hãy cấu hình repo the-core cho tài khoản của mình:
1. Kiểm tra node -v (>= 24).
2. Chạy `agy models` (và kiểm tra xem có cài `claude` / `codex` không).
3. Copy `config/routing.preset.agy-claude.example.json` sang `config/routing.local.json` và chỉ sửa nếu tài khoản mình liệt kê tên model khác. Chỉ đổi `claude-opus` / `claude-sonnet` sang `"disabled": false` nếu mình dùng Claude CLI.
4. Chạy `node bin/the-core.ts memory rebuild --json`, `node bin/the-core.ts selfcheck --strict --json`, và `npm test`.
5. Không đọc, in hay sửa file `.env` thật/secret và không chạy `sudo`.
```

<details>
<summary>Muốn tự gõ lệnh thủ công?</summary>

```bash
cd ~/apps/the-core
cp config/routing.preset.agy-claude.example.json config/routing.local.json
node bin/the-core.ts memory rebuild --json
node bin/the-core.ts selfcheck --strict --json
npm test
```

</details>

---

## Bước 3 — Thử 4 lệnh cơ bản

```bash
# 1. Chọn bậc model phù hợp cho tác vụ (tốn 0 token)
node bin/the-core.ts route auto --prompt "Sửa lỗi chính tả trong README" --json

# 2. Ghi bài học đã kiểm chứng vào sổ tay Markdown
node bin/the-core.ts learning record --title "Port conflict fix" --content "Free port 3000 before starting dev server" --tags dev,ports --verified --json

# 3. Tìm lại bài học tức thì
node bin/the-core.ts memory search "port conflict" --json

# 4. Khoá bài học quan trọng để tránh ghi đè hay giảm trọng số
node bin/the-core.ts learning lock port-conflict-fix --json
```

---

## Bước 4 — Ghép cặp với `the Assistant` (Tùy chọn)

Muốn điều khiển từ xa qua Discord kèm thẻ duyệt an toàn? Xem `the-assistant/docs/SETUP.vi.md` — script `deploy/install-linux.sh` sẽ tự sync bản runtime của `the-core` từ `~/apps/the-core` sang `/opt/the-core` mà không đụng repo gốc của bạn.

---

## Xử lý lỗi thường gặp

| Vấn đề | Cách xử lý |
| --- | --- |
| Lỗi cú pháp hoặc `node:sqlite` | Nâng cấp lên Node.js 24 LTS+ (`node -v`). |
| `selfcheck` báo lệch chỉ mục memory | Chạy `node bin/the-core.ts memory rebuild --json`. |
| `learning unlock` bị từ chối | Đây là chốt an toàn mặc định. Muốn mở khoá phải bật `THE_CORE_ALLOW_UNLOCK=1` kèm `--confirm-unlock <id>` và `--reason "<lý do>"`. |
| Phân loại bậc tải chưa hợp ý | Truyền thêm `--min-tier medium` hoặc `--escalate-ambiguous medium` vào `route auto`. |
