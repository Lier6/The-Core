# Hướng Dẫn Cài Đặt Chi Tiết — the Core (Dùng Độc Lập)

Bạn có thể dùng riêng **the Core** ngay trong terminal hoặc trình soạn code — không cần bot Discord, không cần server chạy nền và không cần cài gói npm.

![Chức năng của the Core](./images/core-architecture.svg)

---

## Bước 0 — Chuẩn bị

- [ ] **Node.js 24 trở lên** (`node -v`).
- [ ] **Git** (`git --version`).
- [ ] *(Tùy chọn)* Có sẵn AI CLI (`agy`, `claude`, hoặc `codex`) nếu muốn điền danh sách model thật.

---

## Bước 1 — Tải repo và kiểm tra

```bash
git clone https://github.com/Lier6/The-Core.git the-core
cd the-core
npm test
```

**Không** cần chạy `npm install` vì **the Core** có `0` thư viện phụ thuộc.

---

## Bước 2 — Thay tên model mẫu (`config/routing.local.json`)

![Thay tên model mẫu bằng tên model thật](./images/model-mapping.svg)

File mẫu `config/routing.example.json` chỉ chứa tên trung lập (`heavy-high`, `heavy-medium`, `light-low`, `fast-low`). Hãy copy sang file cấu hình riêng trước khi điền tên model thật:

```bash
cp config/routing.example.json config/routing.local.json
```

Nếu dùng `agy`, xem danh sách model thật của bạn bằng:

```bash
agy models
```

Điền tên model thật vào `models` và `defaultModel` trong `config/routing.local.json` (file này đã nằm trong `.gitignore`). Các nhóm `claude` và `codex` đã có sẵn khung với `"disabled": true` — chỉ cần bỏ cờ đó khi muốn bật.

---

## Bước 3 — Tạo chỉ mục tìm kiếm và tự kiểm tra

```bash
node bin/the-core.ts memory rebuild --json
node bin/the-core.ts selfcheck --strict --json
```

Khi chạy ổn định, kết quả sẽ có `"ok": true` và `"error": 0`.

---

## Bước 4 — Thử 4 lệnh cơ bản

```bash
# 1. Hỏi xem việc này nên dùng model nhẹ hay mạnh (tốn 0 token)
node bin/the-core.ts route auto --prompt "Sửa lỗi chính tả trong README" --json

# 2. Ghi một bài học đã kiểm chứng vào sổ tay Markdown
node bin/the-core.ts learning record --title "Port conflict fix" --content "Free port 3000 before starting dev server" --tags dev,ports --verified --json

# 3. Tìm lại bài học cũ tức thì
node bin/the-core.ts memory search "port conflict" --json

# 4. Khoá bài học quan trọng để không bị ghi đè hay giảm trọng số
node bin/the-core.ts learning lock port-conflict-fix --json
```

---

## Bước 5 — Kết nối với `the Assistant` (Tùy chọn)

Muốn điều khiển từ xa trên Discord? Xem hướng dẫn kèm hình ở repo `the-assistant` (`docs/SETUP.vi.md`) và trỏ 3 biến này vào thư mục `the-core`:

```env
THE_CORE_BIN=node
THE_CORE_ENTRY=/opt/the-core/bin/the-core.ts
THE_CORE_ROOT=/opt/the-core
```

---

## Xử lý lỗi thường gặp

| Vấn đề | Cách xử lý |
| --- | --- |
| Lỗi cú pháp hoặc `node:sqlite` | Nâng cấp lên Node.js 24 LTS+ (`node -v`). |
| `selfcheck` báo lệch chỉ mục memory | Chạy `node bin/the-core.ts memory rebuild --json`. |
| `learning unlock` bị từ chối | Đây là chốt an toàn mặc định. Muốn mở khoá phải bật `THE_CORE_ALLOW_UNLOCK=1` kèm `--confirm-unlock <id>` và `--reason "<lý do>"`. |
| Phân loại bậc tải chưa hợp ý | Truyền thêm `--min-tier medium` hoặc `--escalate-ambiguous medium` vào `route auto`. |
