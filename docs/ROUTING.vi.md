# Router chọn model thế nào?

**Tiếng Việt** | [English](./ROUTING.md) · [Về README](../README.vi.md)

Bảng bậc tải nằm ở [README](../README.vi.md#preset-định-tuyến-sẵn).

Cột "Các nhóm trong bậc" **không phải** thứ tự ưu tiên cố định: nhóm đứng đầu không tự động được chọn. `route auto` làm lần lượt:

1. **Chọn bậc tải** từ nội dung yêu cầu. Yêu cầu viết lại, làm lại hoặc chuyển framework được xét theo đối tượng: cả hệ thống hay "toàn bộ module" là `high`, một module là `medium`, một hàm là `low` hoặc `medium`, câu chữ là việc nhẹ. Vế sau dấu phẩy, "và", "rồi", "then" hoặc "so" không nêu đối tượng thì dùng đối tượng của vế trước; phần sau "nhưng", "để", "đến khi", "until", "but", "so" không được tính vào phạm vi, kể cả đích chuyển đổi nêu ở đó ("viết lại hàm này để sau chuyển sang Go"); "đừng A hay B" từ chối cả hai (riêng "so rewrite…", "so please/let's/we should rewrite…" vẫn là một yêu cầu); đối tượng và phạm vi chỉ được tìm trong khoảng 400 ký tự sau mỗi động từ. `all`/`tất cả` chỉ tính là phạm vi toàn bộ khi đứng ngay sau động từ, ngay trước đối tượng được làm lại hoặc ở cuối vế ("xử lý tất cả đơn hàng" không tính). Câu nhờ viết một văn bản *về* đợt viết lại ("viết commit message cho đợt refactor hệ thống") và lệnh chạy lại bản build ("rebuild the app and redeploy") không tính là viết lại. Thiếu thông tin thì kết quả có `ambiguous: true`; riêng trường hợp thiếu đối tượng không hạ độ tin cậy khi yêu cầu đã được xếp `medium`/`high` vì lý do khác.
2. **Bỏ nhóm không dùng được:** đang tắt, đang tạm nghỉ vì hết lượt, hoặc bị loại bằng `--exclude-groups`. Cả bậc không còn nhóm nào mới sang bậc dự phòng (`fallbackTiers`).
3. **Chấm điểm độ hợp việc:** so `capabilities` của từng nhóm với loại việc (ví dụ rà soát bảo mật cần `audit`, làm tính năng cần `orchestrator`).
4. **Xét quota** nếu có `--provider-headroom <cli=phần trăm còn lại>`: trong cùng bậc, CLI còn dưới 20% bị xếp cuối; các CLI khác được cộng thêm điểm theo nấc 25% (CLI không khai báo tính là 50%).
5. **Hòa điểm** mới dùng thứ tự trong bảng (khi có quota thì ưu tiên CLI còn nhiều hơn trước).

Nếu bạn ép `--model` hoặc `--provider`, nhóm khớp được xét trước tất cả. **the Assistant** tự truyền số quota.

## 3 ví dụ chạy thật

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
