# ADR 0005 — Chiến lược kiểm thử

- **Trạng thái**: Accepted
- **Ngày**: 2026-12-25

## Bối cảnh

Dự án là base backend cho nhiều tính năng về sau, nên bộ test phải vừa nhanh để chạy trong vòng lặp dev/pre-push, vừa đủ tin cậy để bảo vệ các luồng nhạy cảm (auth, RBAC, rate limit, idempotency, soft delete, audit, cache). Yêu cầu cụ thể: unit test deterministic (không mạng thật, mock boundary, fake timers), integration test với Postgres/Redis thật qua Testcontainers có migrations và dọn dữ liệu, e2e test toàn luồng qua Fastify `inject`, coverage tối thiểu 80% toàn cục và 90% cho `src/modules/auth/**` + `src/infra/cache/**`.

## Quyết định

### Test runner & cấu hình

- **Vitest** cho cả 3 tầng (`vitest.config.mjs` unit + coverage; `vitest.integration.config.mjs`; `vitest.e2e.config.mjs`), TS native, không cần build trước khi test.
- Scripts: `test` (unit), `test:unit`, `test:integration`, `test:e2e`, `test:cov`, `test:watch`.
- Coverage provider v8, reporter text/lcov/html/json-summary ra `coverage/` (artifact CI). Ngưỡng: toàn cục 80% lines/branches/functions/statements; riêng `src/modules/auth/**` và `src/infra/cache/**` 90%. Exclude `main.ts`, `worker.ts`, bootstrap/module wiring, `src/testing`, seed, spec file.
- `vitest` fail nếu không đạt ngưỡng coverage (`pnpm test:cov`); CI có job `coverage` riêng đọc `coverage/coverage-summary.json` để gate bổ sung và upload artifact.

### Ba tầng test

| Tầng | Vị trí | Hạ tầng | Phạm vi |
| --- | --- | --- | --- |
| **Unit** | cạnh file nguồn `src/**/*.spec.ts` | Không mạng/Docker; mock boundary | Helper, service, guard, interceptor, filter, mapper lỗi, cấu hình |
| **Integration** | `test/integration/*.int-spec.ts` | Testcontainers `postgres:16-alpine` + `redis:7-alpine`; chạy migration, reset/seed/factories trước mỗi test | Repository/service với DB/Redis thật: auth rotation/reuse, users/roles/RBAC, cache/invalidation, lock, rate limit, audit |
| **E2E** | `test/e2e/*.e2e-spec.ts` | Dựng app thật bằng `createApp(env)` + Testcontainers, gọi `app.inject` | Luồng HTTP đầy đủ: auth (login/refresh/logout), users + RBAC, rate limit 429, health/ready/metrics, error envelope, idempotency |

### Nguyên tắc deterministic

- **Fake timers** (`vi.useFakeTimers`/`setSystemTime`) cho logic thời hạn (JWT exp, refresh expiry, rate limit window, lock TTL, pagination); thời gian nghiệp vụ đi qua helper UTC (`nowUtc`, `isExpired`...).
- **Mock boundary, không mock logic đang test**: fake Redis in-memory (`src/testing/fake-redis.ts`) cho unit test cache/lock/rate limit/idempotency/access snapshot; mock logger (`src/testing/mock-logger.ts`); mock S3/nodemailer/Prisma ở unit; testcontainers thật ở integration/e2e.
- **Không gọi mạng thật** ở unit (không SMTP, S3, DNS); env test dựng bằng `test/helpers/test-env.ts` với secret giả đủ độ dài.
- **Dữ liệu test**: factory (faker) tạo user/role/permission/file/audit trong `test/helpers/factories.ts`; `database.ts` truncate/reset giữa các test; `infra.ts` quản lý lifecycle container dùng chung trong file.
- Luồng bắt buộc có test: refresh token reuse detection (thu hồi family + audit), rate limit 429 + header, permission guard (thiếu quyền 403, đúng quyền qua), cache hit + invalidation (PATCH user/role), idempotency (replay, 409 khác payload, in-progress), health/ready, error mapping (AppError/Zod/Http/Prisma → envelope), soft delete (ẩn khỏi list/detail, chặn đăng nhập, revoke refresh token), audit ghi nhận hành động.

### Chất lượng mã trong CI

- ESLint flat config strict (`strictTypeChecked`, `stylisticTypeChecked`, import-x, unicorn, sonarjs, security, promise) + rule nội bộ (cấm `console.*`, `any`, `process.env` ngoài `src/config`, import xuyên module nội bộ, giới hạn complexity) chạy `--max-warnings=0`.
- Prettier + `.editorconfig` + `.gitattributes`; `knip` phát hiện dead code/unused export/dependency.
- Git hooks: pre-commit (lint-staged ESLint `--fix` + Prettier), commit-msg (commitlint Conventional Commits), pre-push (`typecheck` + `test:unit`).

## Hệ quả

- **Tích cực**: vòng phản hồi nhanh với unit test; integration/e2e dùng Postgres/Redis thật nên bắt được lỗi schema/transaction/Lua/fastify thực tế; coverage gate bảo vệ vùng nhạy cảm; deterministic nhờ fake timers/fake Redis tránh test flaky; CI chia job song song (quality, unit, coverage, integration, e2e, build, security) với fail-fast.
- **Tiêu cực**: integration/e2e cần Docker và tốn thời gian hơn (pull image, khởi container, migrate), không chạy được trong môi trường không có Docker (ví dụ máy dev chỉ có Node); testcontainers có thể bị ảnh hưởng bởi mạng/registry; fake Redis in-memory chỉ mô phỏng các lệnh dùng trong app nên cần cập nhật khi thêm lệnh mới; coverage 90% ở auth/cache đòi hỏi bảo trì test khi thêm nhánh.
- **Vận hành CI**: job `integration`/`e2e` chạy trên GitHub hosted runner (có Docker sẵn); local cần Docker daemon; load test là công cụ riêng (xem LOAD_TEST.md), không chạy trong CI mặc định.

## Phương án thay thế

- **Jest**: phổ biến nhưng chậm hơn, cấu hình TS/ESM rườm rà hơn Vitest; Vitest API quen thuộc và nhanh hơn.
- **Chỉ mock toàn bộ DB (unit-heavy)**: nhanh nhưng bỏ qua lỗi transaction/Lua/Prisma thật — không đủ cho yêu cầu về reuse detection, cache invalidation, idempotency.
- **Chỉ integration/e2e, bỏ unit**: chậm, khó bao phủ nhánh lỗi hiếm và không chạy được ở pre-push không Docker.
- **SQLite in-memory thay Postgres cho integration**: nhanh nhưng khác hành vi (kiểu dữ liệu, transaction, index, SQL dialect) → không đại diện môi trường thật.
