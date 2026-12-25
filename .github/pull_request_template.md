## Mô tả

<!-- Tóm tắt thay đổi và lý do tại sao cần thay đổi này. -->

## Loại thay đổi

- [ ] feat (tính năng mới)
- [ ] fix (sửa lỗi)
- [ ] refactor / perf
- [ ] docs
- [ ] chore / ci / deps
- [ ] breaking change (mô tả bên dưới)

## Checklist

- [ ] Đã tự review lại diff và không còn code thừa / debug / `TODO`
- [ ] `pnpm lint` và `pnpm format:check` pass với `--max-warnings=0`
- [ ] `pnpm typecheck` pass
- [ ] `pnpm test:unit` pass; đã bổ sung unit test cho logic/helper mới
- [ ] `pnpm test:integration` và `pnpm test:e2e` pass (hoặc nêu rõ lý do nếu bỏ qua)
- [ ] Không commit secret, `.env`, credentials hay token thật
- [ ] Cập nhật tài liệu / ADR nếu thay đổi kiến trúc, API, biến môi trường hoặc vận hành
- [ ] Đã kiểm tra ảnh hưởng migration / rollback (nếu có thay đổi Prisma schema)

## Kiểm thử đã chạy

<!-- Liệt kê các lệnh hoặc kịch bản đã chạy và kết quả. -->

## Ảnh hưởng & rollback

<!-- Mô tả ảnh hưởng tới API, dữ liệu, cấu hình triển khai và cách rollback nếu cần. -->

## Liên kết

<!-- Issue / tài liệu liên quan. -->
