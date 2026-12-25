# ADR 0002 — Prisma + PostgreSQL

- **Trạng thái**: Accepted
- **Ngày**: 2026-12-25

## Bối cảnh

Dữ liệu có quan hệ rõ ràng: `User` ↔ `UserRole` ↔ `Role` ↔ `RolePermission` ↔ `Permission`, `RefreshToken` theo family, `AuditLog` bất biến, `File` metadata; cần transaction, unique constraint, index theo cursor pagination và migrations có version trong repo. Đội ngũ dùng TypeScript strict, ưu tiên type an toàn và tránh SQL viết tay.

## Quyết định

Dùng **PostgreSQL 16** và **Prisma ORM 6** (schema tại `prisma/schema.prisma`, migrations trong `prisma/migrations/`).

- Mọi truy vấn qua Prisma Client (không raw SQL ghép chuỗi) → giảm rủi ro SQL injection.
- Ràng buộc và tính toàn vẹn đặt ở DB: unique `users.email`, unique `refresh_tokens.token_hash`, khóa chính ghép cho `role_permissions (role_id, permission_id)` và `user_roles (user_id, role_id)`, index theo truy vấn cursor/list/audit; soft delete bằng `deleted_at`.
- Transaction dùng cho luồng nhiều bước: xoay refresh token (kèm conditional `updateMany` để chống race), tạo user + gán role, xóa mềm user + thu hồi refresh token.
- Migrations **forward-only** có version; CI/CD chạy `pnpm prisma:migrate:deploy` ở job riêng trước deploy với kết nối trực tiếp (không qua PgBouncer transaction pool); dev dùng `prisma migrate dev`.
- Prisma Client được generate theo từng bước (`pnpm prisma:generate`), trong Docker prod stage chạy `pnpm prisma generate && pnpm prune --prod` để không phụ thuộc `.prisma` được copy chéo stage.
- PgBouncer tương thích: Prisma hỗ trợ `?pgbouncer=true&connection_limit=<n>` (xem RUNBOOK mục 6.2).

## Hệ quả

- **Tích cực**: type an toàn end-to-end từ schema; migrations rõ ràng, dễ review; quan hệ/index khai báo tập trung; Prisma hỗ trợ PgBouncer, cursor/offset pagination tiện lợi; Postgres mạnh về transaction, JSONB (audit metadata) và hệ sinh thái backup/PITR.
- **Tiêu cực**: Prisma có lớp engine/binary riêng → phải chú ý generate client đúng môi trường và kích thước image; một số truy vấn phức tạp/bulk cần viết `$transaction` hoặc raw SQL có kiểm soát (hiện chưa cần); không có soft-delete tự động (phải lọc `deletedAt: null` ở service, đang được test đảm bảo); migration đổi cột phá vỡ cần tuân thủ expand-contract để zero-downtime.
- **Vận hành**: backup `pg_dump`/PITR (RUNBOOK mục 5.1); theo dõi `pg_stat_activity`, connection pool, slow query; index hiệu chỉnh theo query thực tế.

## Phương án thay thế

- **TypeORM**: quen thuộc với Nest nhưng type-safety yếu hơn, migration và quan hệ dễ lệch schema.
- **Drizzle ORM**: nhẹ, SQL-like, type tốt nhưng hệ sinh thái migration/tooling kém chín hơn Prisma; cần nhiều viết tay hơn.
- **Kysely + raw SQL**: kiểm soát tối đa nhưng tốn công dựng schema/migration/typing.
- **MySQL/SQLite**: MySQL thiếu một số tính năng tiện dụng (JSONB, partial index...); SQLite không phù hợp production đa instance/PgBouncer.
- **MongoDB**: không cần linh hoạt schema; dữ liệu quan hệ/quyền/audit phù hợp mô hình relational hơn.
