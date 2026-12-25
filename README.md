# base-be

Backend base production-ready xây dựng trên **NestJS 11 + Fastify 5 + Prisma 6 + PostgreSQL 16 + Redis 7**, với xác thực JWT/refresh token rotation, RBAC theo permission, cache Redis, rate limiting, idempotency, BullMQ worker gửi mail, lưu trữ S3/MinIO, audit log, structured logging (pino), metrics Prometheus, Swagger, test suite nhiều tầng và pipeline CI/CD + Docker đa kiến trúc.

## Tính năng chính

- **Xác thực & phân quyền**: access token JWT ngắn hạn + refresh token opaque xoay vòng theo family, phát hiện tái sử dụng refresh token và thu hồi toàn bộ family; mật khẩu băm bằng `scrypt`; RBAC theo permission (`users:*`, `roles:*`, `files:*`, `audit:read`); vô hiệu hóa/xóa mềm tài khoản có hiệu lực ngay.
- **API nhất quán**: envelope `{ data, meta? }`, lỗi `{ error: { code, message, details?, requestId } }`; `x-request-id` được sinh hoặc chấp nhận từ client và xuyên suốt log/audit/response.
- **Hạ tầng dùng chung**: Redis cache (cache-aside), distributed lock (token an toàn + release bằng Lua), rate limit theo cửa sổ cố định (Lua), idempotency cho request ghi, retry/backoff helper, phân trang cursor có HMAC, sanitize/redact dữ liệu nhạy cảm.
- **Nghiệp vụ mẫu**: quản lý người dùng (cursor pagination, tìm kiếm, cache chi tiết, soft delete, đổi role), role/permission, audit log bất biến, upload file lên S3/MinIO kèm presigned download URL, hàng đợi mail BullMQ xử lý bởi worker riêng.
- **Vận hành & quan sát**: `/health` (liveness), `/health/ready` (kiểm tra DB + Redis), `/metrics` (prom-client, bảo vệ bằng `METRICS_TOKEN` tùy chọn), log JSON có `requestId`/`userId`, graceful shutdown.
- **Chất lượng mã nguồn**: ESLint flat config strict (typescript-eslint, import-x, unicorn, sonarjs, security, promise), Prettier, knip chống dead code, husky + lint-staged + commitlint.
- **Kiểm thử**: unit test (Vitest, mock boundary, fake timers), integration test với Testcontainers (Postgres + Redis thật, tự chạy migration), e2e qua `app.inject`; ngưỡng coverage toàn cục ≥ 80% và auth/cache ≥ 90%.
- **Docker & CI/CD**: Dockerfile multi-stage (deps/build/prod-deps/runtime) chạy non-root với `dumb-init`; docker-compose đầy đủ Postgres/Redis/Mailpit/MinIO + profile observability; GitHub Actions lint/test/build/coverage/security scans, CodeQL, CD buildx amd64+arm64, Trivy image gate, migrate + deploy staging/production, semantic-release.

## Yêu cầu

- Node.js >= 22.12 (repo đang phát triển với Node 22/24/26; CI dùng Node 22).
- pnpm >= 10 (repo ghim `pnpm@12.21.0` qua `packageManager`; `corepack enable` hoặc cài pnpm tương ứng).
- Docker Engine + Docker Compose v2 (cho Postgres/Redis/Mailpit/MinIO và cho Testcontainers khi chạy integration/e2e).

## Bắt đầu nhanh

### Cách A — Chạy app trên host, dịch vụ nền bằng Docker (khuyến nghị khi phát triển)

```bash
cp .env.example .env
pnpm install
docker compose up -d postgres redis mailpit minio minio-init
pnpm prisma:generate
pnpm prisma:migrate
pnpm prisma:seed
pnpm dev
```

- API: <http://localhost:3000/api/v1>
- Swagger UI: <http://localhost:3000/docs>
- Health: <http://localhost:3000/health> và <http://localhost:3000/health/ready>

### Cách B — Chạy toàn bộ stack bằng Docker Compose

```bash
cp .env.example .env
pnpm docker:up          # app + worker + postgres + redis + mailpit + minio + minio-init
docker compose exec app pnpm prisma:seed
```

Container `app` tự chạy `prisma migrate deploy` trước khi khởi động `pnpm dev`, và có mount source code để watch. Nếu hot reload không nhận thay đổi trên Windows, hãy dùng Cách A (chạy `pnpm dev` trên host).

Dừng stack: `pnpm docker:down` (thêm `-v` nếu muốn xóa volume dữ liệu).

### Tài khoản seed

Lấy từ `SEED_ADMIN_EMAIL`/`SEED_ADMIN_PASSWORD` và `SEED_USER_EMAIL`/`SEED_USER_PASSWORD` (mặc định trong `.env.example`):

| Email | Mật khẩu | Role |
| --- | --- | --- |
| `admin@example.com` | `Admin@123456` | `admin` (toàn bộ permission) |
| `user@example.com` | `User@123456` | `user` (chỉ `files:*`) |

Đây là mật khẩu demo cho môi trường local; **không dùng lại ở môi trường thật**.

### Thử nhanh luồng đăng nhập

```bash
curl -s -X POST http://localhost:3000/api/v1/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"admin@example.com","password":"Admin@123456"}'
```

Dùng `accessToken` trả về cho header `Authorization: Bearer <token>`, sau đó gọi `GET /api/v1/auth/me`, `GET /api/v1/users` (với tài khoản admin) hoặc `GET /api/v1/files` (với tài khoản user).

## Scripts

| Script | Mô tả |
| --- | --- |
| `pnpm dev` | Chạy API ở chế độ watch (`node --watch` + SWC register, tự đọc `.env`). |
| `pnpm dev:worker` | Chạy worker xử lý queue mail ở chế độ watch. |
| `pnpm build` | Build production bằng `tsc` + `tsc-alias` ra `dist/`. |
| `pnpm start:prod` | Chạy `node dist/main.js`. |
| `pnpm start:worker` | Chạy `node dist/worker.js`. |
| `pnpm lint` / `pnpm lint:fix` | ESLint toàn repo, `--max-warnings=0`. |
| `pnpm format` / `pnpm format:check` | Prettier ghi đè / kiểm tra định dạng. |
| `pnpm typecheck` | `tsc --noEmit`. |
| `pnpm knip` | Phát hiện file, export, dependency thừa. |
| `pnpm prisma:generate` | Sinh Prisma Client. |
| `pnpm prisma:migrate` | Tạo/chạy migration ở môi trường dev. |
| `pnpm prisma:migrate:deploy` | Áp migration cho môi trường triển khai. |
| `pnpm prisma:seed` | Seed permission, role mặc định và tài khoản demo. |
| `pnpm docker:up` / `pnpm docker:down` | Bật/tắt stack Docker Compose. |
| `pnpm test` / `pnpm test:unit` | Chạy unit test (Vitest, không cần Docker). |
| `pnpm test:integration` | Chạy integration test với Testcontainers (cần Docker). |
| `pnpm test:e2e` | Chạy e2e test qua Fastify `inject` (cần Docker). |
| `pnpm test:cov` | Unit test kèm coverage và kiểm tra ngưỡng. |
| `pnpm test:watch` | Unit test ở chế độ watch. |
| `pnpm test:load` | Load test bằng autocannon (`scripts/load-test.mjs`). |

## Cấu trúc thư mục

```text
.
├── .github/
│   ├── workflows/            # ci.yml, codeql.yml, cd.yml
│   ├── ISSUE_TEMPLATE/       # bug_report.yml, feature_request.yml, config.yml
│   ├── dependabot.yml
│   └── pull_request_template.md
├── .husky/                   # pre-commit, commit-msg, pre-push
├── docker/                   # cấu hình Prometheus và Grafana provisioning (profile observability)
├── docs/
│   ├── adr/                  # 0001..0006 — Architecture Decision Records
│   ├── ARCHITECTURE.md
│   ├── LOAD_TEST.md
│   ├── RUNBOOK.md
│   └── SECURITY.md
├── prisma/
│   ├── migrations/
│   ├── schema.prisma
│   ├── seed-core.ts          # logic seed dùng lại được
│   └── seed.ts               # entrypoint prisma db seed
├── scripts/
│   └── load-test.mjs         # autocannon load test
├── src/
│   ├── common/
│   │   ├── auth/             # hằng số permission, role mặc định
│   │   ├── decorators/       # @Public, @RequirePermissions, @CurrentUser
│   │   ├── errors/           # AppError, error codes
│   │   ├── filters/          # AllExceptionsFilter, mapError
│   │   ├── helpers/          # crypto, date, error, retry, pagination, sanitize, password, request-context...
│   │   ├── http/             # envelope, principal, response interceptor
│   │   └── logger/           # AppLogger interface
│   ├── config/               # env schema (zod) + config module
│   ├── infra/
│   │   ├── cache/            # CacheService (Redis cache-aside)
│   │   ├── health/           # liveness/readiness
│   │   ├── idempotency/      # interceptor + service
│   │   ├── lock/             # distributed lock
│   │   ├── logger/           # pino factory + Nest adapter
│   │   ├── mail/             # nodemailer transport + templates
│   │   ├── metrics/          # prom-client registry + /metrics
│   │   ├── prisma/           # PrismaService
│   │   ├── queue/            # BullMQ mail queue + processor
│   │   ├── rate-limit/       # guard + service (Lua)
│   │   ├── redis/            # RedisService, Lua scripts
│   │   └── storage/          # S3/MinIO client + presigned URL
│   ├── modules/
│   │   ├── audit/            # ghi và tra cứu audit log
│   │   ├── auth/             # login/refresh/logout/me, guards, token service
│   │   ├── files/            # upload/list/download/delete mềm
│   │   ├── roles/            # role CRUD, permission catalog, access snapshot
│   │   └── users/            # user CRUD, cache chi tiết, soft delete
│   ├── testing/              # fake Redis, mock logger dùng cho unit test
│   ├── app.module.ts
│   ├── bootstrap.ts          # cấu hình Fastify, Swagger, hooks, error handler
│   ├── main.ts               # API entrypoint
│   └── worker.ts             # BullMQ worker entrypoint
├── test/
│   ├── e2e/                  # *.e2e-spec.ts
│   ├── helpers/              # Testcontainers, app builder, factories, HTTP helper
│   ├── integration/          # *.int-spec.ts
│   └── setup/                # setup dùng chung cho unit test
├── Dockerfile
├── docker-compose.yml
├── .env.example
├── .gitleaks.toml
├── .releaserc.json
├── eslint.config.mjs
├── knip.json
├── vitest*.config.mjs
└── package.json
```

## Biến môi trường

Sao chép `.env.example` thành `.env`. Biến môi trường được validate tập trung bằng zod tại `src/config/env.ts`; ứng dụng fail-fast khi cấu hình sai. Không commit `.env` thật.

### Runtime & HTTP

| Biến | Mặc định | Mô tả |
| --- | --- | --- |
| `NODE_ENV` | `development` | `development` \| `test` \| `production`. |
| `PORT` | `3000` | Cổng HTTP server (1–65535). |
| `HOST` | `0.0.0.0` | Địa chỉ lắng nghe. |
| `LOG_LEVEL` | `info` | `fatal` \| `error` \| `warn` \| `info` \| `debug` \| `trace` \| `silent`. |
| `LOG_PRETTY` | `false` | `true` để bật `pino-pretty` (chỉ nên dùng khi dev). |
| `CORS_ORIGINS` | `http://localhost:5173` | Danh sách origin được phép, phân tách bằng dấu phẩy. |
| `TRUST_PROXY` | `false` | Bật khi chạy sau reverse proxy/LB để lấy IP client đúng. |
| `SWAGGER_ENABLED` | `true` | Bật `/docs` và `/docs-json`; nên tắt hoặc hạn chế ở production. |
| `METRICS_TOKEN` | _(trống)_ | Nếu đặt (≥ 16 ký tự), `/metrics` yêu cầu `Authorization: Bearer <token>`. |

### Database & Redis

| Biến | Mặc định | Mô tả |
| --- | --- | --- |
| `DATABASE_URL` | _(bắt buộc)_ | Chuỗi kết nối PostgreSQL (`postgres://` hoặc `postgresql://`). |
| `REDIS_URL` | _(bắt buộc)_ | Chuỗi kết nối Redis (`redis://` hoặc `rediss://`), gồm mật khẩu nếu có. |

### Auth & JWT

| Biến | Mặc định | Mô tả |
| --- | --- | --- |
| `JWT_ACCESS_SECRET` | _(bắt buộc, ≥ 32 ký tự)_ | Secret ký access token HS256. |
| `JWT_ACCESS_TTL_SEC` | `900` | Thời hạn access token (giây). |
| `JWT_REFRESH_TTL_SEC` | `2592000` | Thời hạn refresh token (giây, mặc định 30 ngày). |
| `JWT_ISSUER` | `base-be` | Giá trị `iss` kiểm tra khi verify. |
| `JWT_AUDIENCE` | `base-be-api` | Giá trị `aud` kiểm tra khi verify. |
| `CURSOR_SECRET` | _(tùy chọn, ≥ 16 ký tự)_ | Secret HMAC cho pagination cursor; nếu bỏ trống sẽ dẫn xuất từ `JWT_ACCESS_SECRET`. |

### Cache, lock, idempotency

| Biến | Mặc định | Mô tả |
| --- | --- | --- |
| `CACHE_PREFIX` | `base-be` | Tiền tố cho toàn bộ key Redis (cache, lock, rate limit, idempotency). |
| `CACHE_TTL_SEC` | `30` | TTL cache chi tiết user (`users:detail:<id>`). |
| `PERMISSIONS_CACHE_TTL_SEC` | `60` | TTL cache access snapshot (`perm:user:<id>`). |
| `IDEMPOTENCY_TTL_SEC` | `86400` | Thời gian lưu kết quả idempotency đã hoàn tất. |
| `IDEMPOTENCY_LOCK_TTL_SEC` | `60` | TTL khóa in-progress cho mỗi idempotency key. |

### Rate limiting

| Biến | Mặc định | Mô tả |
| --- | --- | --- |
| `RATE_LIMIT_MAX` | `100` | Số request tối đa mỗi cửa sổ cho bucket mặc định. |
| `RATE_LIMIT_WINDOW_SEC` | `60` | Độ dài cửa sổ bucket mặc định (giây). |
| `RATE_LIMIT_AUTH_MAX` | `10` | Số request tối đa mỗi cửa sổ cho bucket `auth` (`/api/v1/auth/*`). |
| `RATE_LIMIT_AUTH_WINDOW_SEC` | `60` | Độ dài cửa sổ bucket `auth` (giây). |

### Mail

| Biến | Mặc định | Mô tả |
| --- | --- | --- |
| `MAIL_TRANSPORT` | `smtp` | `smtp` hoặc `json` (tắt gửi mạng, dùng cho test). |
| `MAIL_HOST` | `localhost` | Host SMTP (docker-compose dùng `mailpit`). |
| `MAIL_PORT` | `1025` | Cổng SMTP. |
| `MAIL_SECURE` | `false` | `true` cho implicit TLS; `false` sẽ yêu cầu STARTTLS. |
| `MAIL_USER` | _(trống)_ | Username SMTP (tùy chọn). |
| `MAIL_PASSWORD` | _(trống)_ | Mật khẩu SMTP (tùy chọn). |
| `MAIL_FROM` | `Base BE <no-reply@base-be.local>` | Địa chỉ gửi mặc định. |

### Object storage (S3/MinIO)

| Biến | Mặc định | Mô tả |
| --- | --- | --- |
| `S3_ENDPOINT` | `http://localhost:9000` | Endpoint S3/MinIO. |
| `S3_REGION` | `us-east-1` | Region. |
| `S3_ACCESS_KEY_ID` | `minioadmin` | Access key; production bắt buộc khác `minioadmin`. |
| `S3_SECRET_ACCESS_KEY` | `minioadmin` | Secret key; production bắt buộc khác `minioadmin`. |
| `S3_BUCKET` | `base-be-files` | Tên bucket chứa file. |
| `S3_FORCE_PATH_STYLE` | `true` | Bật path-style (cần cho MinIO). |
| `S3_PRESIGN_EXPIRES_SEC` | `300` | Thời hạn URL tải xuống có chữ ký (giây). |
| `MAX_UPLOAD_BYTES` | `10485760` | Kích thước upload tối đa (byte). |

### Seed

| Biến | Mặc định | Mô tả |
| --- | --- | --- |
| `SEED_ADMIN_EMAIL` | `admin@example.com` | Email tài khoản admin demo. |
| `SEED_ADMIN_PASSWORD` | `Admin@123456` (trong `.env.example`) | Mật khẩu admin demo (≥ 8 ký tự). |
| `SEED_USER_EMAIL` | `user@example.com` | Email tài khoản user demo. |
| `SEED_USER_PASSWORD` | `User@123456` (trong `.env.example`) | Mật khẩu user demo (≥ 8 ký tự). |

## API overview

Base path: `/api/v1` (các endpoint hạ tầng `/health`, `/health/ready`, `/metrics` không có prefix; Swagger ở `/docs`, `/docs-json`). Tài liệu đầy đủ theo schema: Swagger UI tại `/docs`.

### Quy ước chung

- Thành công: `{ "data": ... }` và tùy endpoint có `meta`.
- Lỗi:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Validation failed",
    "details": [{ "path": "email", "code": "invalid_format", "message": "Invalid email address" }],
    "requestId": "6f0c2f6e-6e4b-4c1a-9d0e-4b4f7c58b2a1"
  }
}
```

- `x-request-id`: giữ nguyên nếu client gửi giá trị hợp lệ (`^[A-Za-z0-9._:-]{1,128}$`), ngược lại sinh UUID; luôn trả về trong response header, error body, log và audit log.
- Rate limit: response có `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`; khi vượt ngưỡng trả `429` mã `RATE_LIMITED` kèm `Retry-After`.
- Idempotency: gửi header `Idempotency-Key` (≤ 255 ký tự) cho request `POST`/`PUT`/`PATCH`/`DELETE`. Key được scope theo `method + route + actor` và fingerprint payload:
  - request đầu thực thi bình thường và lưu response envelope;
  - request lặp cùng key + cùng payload trả lại response đã lưu kèm header `idempotency-replayed: true`;
  - cùng key + payload khác → `409 IDEMPOTENCY_KEY_REUSED`;
  - cùng key khi request đầu còn đang chạy → `409 IDEMPOTENCY_IN_PROGRESS`;
  - handler lỗi sẽ giải phóng khóa để client có thể thử lại.
- Cache header: `GET /api/v1/users/:id` trả `x-cache: MISS|HIT` (cache chi tiết user TTL `CACHE_TTL_SEC`).

### Endpoint

#### Auth (`/api/v1/auth`)

| Method | Path | Xác thực | Mô tả |
| --- | --- | --- | --- |
| POST | `/login` | Public | Body `{ email, password }`; trả `accessToken`, `refreshToken`, `tokenType`, `expiresIn`, `refreshExpiresIn`, `user`. |
| POST | `/refresh` | Public | Body `{ refreshToken }`; xoay vòng refresh token; phát hiện tái sử dụng sẽ thu hồi cả family và trả `401 REFRESH_TOKEN_REUSE_DETECTED`. |
| POST | `/logout` | Public | Body tùy chọn `{ refreshToken }`; thu hồi refresh token đó; trả `204`. |
| POST | `/logout-all` | Bearer | Thu hồi toàn bộ refresh token còn hiệu lực của user hiện tại; trả `204`. |
| GET | `/me` | Bearer | Trả thông tin user, `roles`, `permissions` hiện tại (từ access snapshot). |

#### Users (`/api/v1/users`)

| Method | Path | Permission | Mô tả |
| --- | --- | --- | --- |
| POST | `/` | `users:write` | Body `{ email, displayName, password, roles? }`; tạo user, enqueue mail chào mừng, ghi audit `user.create`. |
| GET | `/` | `users:read` | Query `{ cursor?, limit (1–100, mặc định 20), search?, status? }`; trả `{ items, limit, nextCursor }`; cursor ký HMAC, không hợp lệ → `400 INVALID_CURSOR`. |
| GET | `/:id` | `users:read` | Chi tiết user (cache-aside, header `x-cache`). |
| PATCH | `/:id` | `users:write` | Body `{ displayName?, password?, status?, roles? }`; xóa cache chi tiết; đổi role/status sẽ vô hiệu hóa access snapshot; audit `user.update`. |
| DELETE | `/:id` | `users:delete` | Soft delete (`deletedAt`, `DISABLED`), thu hồi refresh token, xóa cache; không cho tự xóa mình (`409 CANNOT_DELETE_SELF`). Trả `204`. |

#### Roles (`/api/v1/roles`)

| Method | Path | Permission | Mô tả |
| --- | --- | --- | --- |
| GET | `/permissions` | `roles:read` | Danh mục permission và mô tả. |
| GET | `/` | `roles:read` | Danh sách role kèm permissions, sắp theo tên. |
| POST | `/` | `roles:write` | Body `{ name, description?, permissions? }`; tạo role tùy chỉnh; audit `role.create`. |
| PATCH | `/:id` | `roles:write` | Cập nhật `description`/`permissions`; vô hiệu hóa access snapshot của toàn bộ user giữ role; không sửa role hệ thống (`409 SYSTEM_ROLE_PROTECTED`). |
| DELETE | `/:id` | `roles:write` | Xóa role tùy chỉnh; role đang được gán → `409 ROLE_IN_USE`; role hệ thống → `409 SYSTEM_ROLE_PROTECTED`. Trả `204`. |

#### Audit logs (`/api/v1/audit-logs`)

| Method | Path | Permission | Mô tả |
| --- | --- | --- | --- |
| GET | `/` | `audit:read` | Query `{ page (≥ 1), limit (1–100), actorId?, action?, resourceType? }`; trả `{ items, meta: { page, limit, total, totalPages, hasNextPage, hasPreviousPage } }`. |

#### Files (`/api/v1/files`)

| Method | Path | Permission | Mô tả |
| --- | --- | --- | --- |
| POST | `/` | `files:write` | `multipart/form-data` với một part tên `file`; lưu object lên S3/MinIO, tạo bản ghi, audit `file.upload`. |
| GET | `/` | `files:read` | Liệt kê file chưa xóa của chính user (trả thêm `meta.count`). |
| GET | `/:id/download` | `files:read` | Trả `{ url, expiresIn }` — presigned URL tải file của chính user. |
| DELETE | `/:id` | `files:delete` | Soft delete file của chính user; audit `file.delete`. Trả `204`. |

#### Hạ tầng

| Method | Path | Mô tả |
| --- | --- | --- |
| GET | `/health` | Liveness: `{ status: "ok", version, uptimeSeconds, timestamp }` (không bọc envelope). |
| GET | `/health/ready` | Readiness: kiểm tra Postgres và Redis; `200` khi cả hai `up`, ngược lại `503` với `{ status: "error", checks: { database, redis } }`. |
| GET | `/metrics` | Prometheus text format (mặc định metrics, `http_requests_total`, `http_request_duration_seconds`, `app_info`). Bảo vệ bằng `METRICS_TOKEN` nếu được cấu hình. |
| GET | `/docs`, `/docs-json` | Swagger UI và OpenAPI JSON (khi `SWAGGER_ENABLED=true`). |

## Kiểm thử

```bash
pnpm test:unit          # nhanh, không cần Docker, không gọi mạng thật
pnpm test:cov           # kèm coverage + ngưỡng
# Cần Docker daemon đang chạy (Testcontainers sẽ khởi tạo postgres:16-alpine và redis:7-alpine):
pnpm test:integration
pnpm test:e2e
```

- **Unit test**: đặt cạnh source (`src/**/*.spec.ts`), dùng fake timers và mock boundary (Redis fake, mock logger, mock Prisma). Một số file có thể đặt tại `test/unit/`.
- **Integration test**: `test/integration/*.int-spec.ts`, chạy với Postgres + Redis thật qua Testcontainers, tự động chạy migration, reset dữ liệu và seed trước mỗi test.
- **E2E test**: `test/e2e/*.e2e-spec.ts`, dựng app đầy đủ với `createApp(env)` và gọi qua `app.inject` (không mở cổng mạng).
- **Ngưỡng coverage** (cấu hình trong `vitest.config.mjs`): toàn cục ≥ 80% cho lines/branches/functions/statements; riêng `src/modules/auth/**` và `src/infra/cache/**` ≥ 90%.
- Các luồng bắt buộc đã có test: refresh token reuse detection, rate limit 429, permission guard, cache hit + invalidation, idempotency, health, error mapping, soft delete, audit.

Xem thêm [docs/LOAD_TEST.md](docs/LOAD_TEST.md) để chạy load test bằng autocannon.

## Docker & dịch vụ dev

`docker-compose.yml` (project name `base-be`) cung cấp:

| Dịch vụ | Cổng host | Ghi chú |
| --- | --- | --- |
| `app` | `3000` | NestJS API (watch), tự chạy `prisma migrate deploy`. |
| `worker` | — | BullMQ worker xử lý mail. |
| `postgres` | `5432` | PostgreSQL 16 Alpine, DB `base_be`, user/pass `postgres`/`postgres`. |
| `redis` | `6379` | Redis 7 Alpine, mật khẩu `dev-redis-password`, bật AOF. |
| `mailpit` | `1025` (SMTP), `8025` (UI) | Bắt mail dev; UI <http://localhost:8025>. |
| `minio` | `9000` (API), `9001` (Console) | S3-compatible; Console <http://localhost:9001>, `minioadmin`/`minioadmin`. |
| `minio-init` | — | Tạo bucket `base-be-files` rồi thoát. |
| `prometheus` | `9090` | Profile `observability`, scrape `app:3000/metrics`. |
| `grafana` | `3001` | Profile `observability`, `admin`/`admin`, datasource Prometheus được provision sẵn. |

Bật kèm observability: `docker compose --profile observability up -d` (Prometheus <http://localhost:9090>, Grafana <http://localhost:3001>). Nếu đặt `METRICS_TOKEN`, cần cấu hình authorization cho Prometheus hoặc bỏ trống token ở môi trường dev.

Mọi service đều có healthcheck (trừ mailpit/minio-init) và giới hạn log `json-file` xoay vòng `10m × 3` để tránh đầy đĩa.

Dockerfile gồm các stage: `base`, `deps`, `development`, `build`, `prod-deps`, `runtime` — runtime chạy user `node` (non-root), entrypoint `dumb-init`, lệnh `node dist/main.js`, có `HEALTHCHECK` gọi `/health` và OCI labels. Worker dùng cùng image với command `node dist/worker.js`.

## CI/CD

- [`.github/workflows/ci.yml`](.github/workflows/ci.yml): trên push/PR vào `main`; permissions tối thiểu, concurrency cancel-in-progress, cache pnpm; các job `quality` (lint, format check, typecheck, knip), `unit`, `coverage` (ngưỡng + artifact), `integration` (Testcontainers), `e2e`, `build`, `security` (`pnpm audit --audit-level=high`, gitleaks, Trivy fs); các job sau phụ thuộc `quality` để fail-fast.
- [`.github/workflows/codeql.yml`](.github/workflows/codeql.yml): CodeQL `javascript-typescript` (security-extended) cho PR, push `main` và lịch hàng tuần.
- [`.github/workflows/cd.yml`](.github/workflows/cd.yml): push `main` và tag `v*.*.*`; verify source → buildx multi-arch `linux/amd64,linux/arm64` theo digest → Trivy image scan gate → promote digest sang tag semver/sha/branch → migrate DB (staging/production) → deploy qua environment + secrets template → smoke test `/health` và `/health/ready` → semantic-release (tag + CHANGELOG). Rollback guidance được ghi vào job summary và [docs/RUNBOOK.md](docs/RUNBOOK.md).
- [`.github/dependabot.yml`](.github/dependabot.yml): cập nhật hàng tuần cho npm, GitHub Actions và Docker.
- Semantic-release cấu hình tại [`.releaserc.json`](.releaserc.json) (commit-analyzer, release-notes-generator, changelog, npm version không publish, git commit, GitHub release). Cần secret tùy chọn `RELEASE_TOKEN` (PAT) nếu muốn tag do semantic-release tạo kích hoạt tiếp workflow CD production.

Chi tiết secrets/vars cần cấu hình cho CD và hướng dẫn branch protection nằm trong [docs/RUNBOOK.md](docs/RUNBOOK.md) và [CONTRIBUTING.md](CONTRIBUTING.md).

## Tài liệu

- [Kiến trúc](docs/ARCHITECTURE.md) — luồng request, module boundary, cache/queue, chiến lược mở rộng.
- [Bảo mật](docs/SECURITY.md) — checklist OWASP Top 10 và biện pháp tương ứng.
- [Runbook](docs/RUNBOOK.md) — vận hành, log, backup/restore, Redis degradation, scale ngang, sự cố, xoay secret, rollback.
- [Load test](docs/LOAD_TEST.md) — kịch bản autocannon và cách diễn giải.
- [Đóng góp](CONTRIBUTING.md) — branch, commit, checklist PR, branch protection.
- ADR: [0001 — Framework](docs/adr/0001-framework-nestjs-fastify.md), [0002 — Prisma & PostgreSQL](docs/adr/0002-prisma-postgresql.md), [0003 — Auth token](docs/adr/0003-auth-token-strategy.md), [0004 — Cache Redis](docs/adr/0004-redis-cache-and-coordination.md), [0005 — Testing](docs/adr/0005-testing-strategy.md), [0006 — API envelope, idempotency & rate limit](docs/adr/0006-api-envelope-idempotency-rate-limit.md).

## Định hướng mở rộng

Các hạng mục sau cố ý **chưa triển khai** trong base này (xem [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#định-hướng-mở-rộng)): WebSocket, GraphQL, multi-tenancy, transactional outbox, OAuth/SSO/2FA, API keys, L1 cache, Helm chart cho Kubernetes, i18n.

## Giấy phép

MIT — xem [LICENSE](LICENSE).
