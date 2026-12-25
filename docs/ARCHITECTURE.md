# Kiến trúc hệ thống — base-be

## 1. Tổng quan

`base-be` là một **modular monolith** chạy trên NestJS 11 với HTTP adapter Fastify 5, truy cập dữ liệu qua Prisma 6 / PostgreSQL 16, dùng Redis 7 cho cache, distributed lock, rate limit, idempotency và backend cho BullMQ; file lưu trên S3-compatible storage (MinIO khi dev); mail gửi qua SMTP (Mailpit khi dev). Ứng dụng có hai tiến trình tách biệt dùng chung một codebase và image:

- **API process** (`src/main.ts` → `dist/main.js`): phục vụ HTTP, không giữ state cục bộ bắt buộc → scale ngang tự do.
- **Worker process** (`src/worker.ts` → `dist/worker.js`): tiêu thụ BullMQ queue `mail`, concurrency 5, có graceful shutdown theo `SIGTERM`/`SIGINT`.

Nguyên tắc thiết kế:

- **Stateless API**: access token tự chứa; refresh token lưu DB; cache/rate limit/idempotency/queue đều nằm ở Redis dùng chung.
- **Phân lớp rõ ràng**: `common` ← `config`/`infra` ← `modules` ← `bootstrap`/`app.module`. Các quy tắc này được ESLint (`import-x/no-restricted-paths`, `no-restricted-imports`, `import-x/no-cycle`) cưỡng chế.
- **Module boundary**: module này chỉ được import module khác qua public barrel `src/modules/<name>/index.ts`; mọi import nội bộ khác đều bị ESLint chặn.
- **Config tập trung**: mọi biến môi trường đi qua zod schema ở `src/config/env.ts`; ngoài `src/config/**` không được đọc `process.env` (ESLint `no-restricted-syntax`), thay vào đó inject `APP_ENV`. Cấu hình sai → fail-fast ngay khi khởi động.
- **Lỗi nhất quán**: nghiệp vụ ném `AppError` + `ERROR_CODES`; tầng filter/error handler ánh xạ mọi loại lỗi (zod, Fastify, Prisma, lỗi lạ) về một envelope duy nhất, lỗi 500 không lộ chi tiết nội bộ.

## 2. Công nghệ

| Thành phần | Lựa chọn | Vai trò |
| --- | --- | --- |
| Runtime | Node.js ≥ 22.12, TypeScript strict | ESM/CommonJS build qua `tsc` + `tsc-alias` |
| Web framework | NestJS 11 + Fastify 5 (`@nestjs/platform-fastify`) | DI, module, guard/interceptor/filter; Fastify cho throughput và plugin hệ sinh thái |
| Validation | zod 4 + `nestjs-zod` | DTO/query/param schema, `ZodValidationPipe` toàn cục, OpenAPI cleanup |
| ORM / DB | Prisma 6 + PostgreSQL 16 | Type-safe query, migration có version |
| Cache / coordination | Redis 7 (`ioredis`) | Cache-aside, access snapshot, lock, rate limit, idempotency, BullMQ |
| Queue | BullMQ + nodemailer | Mail job bất đồng bộ, retry exponential |
| Object storage | AWS SDK v3 S3 client | MinIO/S3, presigned URL |
| Auth | `@nestjs/jwt` HS256 + refresh token opaque | Access ngắn hạn, refresh rotation theo family |
| Observability | pino, prom-client, `/health`, `/health/ready`, `/metrics` | Log JSON có requestId, metrics Prometheus |
| API docs | `@nestjs/swagger` | `/docs`, `/docs-json` (bật/tắt bằng `SWAGGER_ENABLED`) |
| Test | Vitest 5 + unplugin-swc + Testcontainers | Unit, integration (Postgres/Redis thật), e2e qua `inject` |

## 3. Luồng xử lý một request HTTP

Thứ tự thực thi (Nest lifecycle + Fastify hooks):

```text
Client
  │
  ▼
Fastify (bootstrap.ts)
  ├─ genReqId: dùng x-request-id hợp lệ hoặc randomUUID
  ├─ onRequest hook: set header x-request-id, khởi startedAt,
  │                   requestContext.run({ requestId, ip, userAgent, startedAt }, ...)
  ├─ @fastify/helmet (CSP, security headers), CORS allowlist, multipart (giới hạn size)
  ├─ body parser (JSON) — lỗi parse / media type / payload quá lớn do Fastify error handler xử lý
  ▼
Nest global pipeline (thứ tự khai báo trong app.module.ts)
  1. AuthGuard          — @Public? nếu không: verify JWT → access snapshot → gắn request.user + ALS userId
  2. RateLimitGuard     — bucket auth/default, Lua fixed-window, headers X-RateLimit-*, 429 nếu vượt
  3. PermissionsGuard   — kiểm tra @RequirePermissions với permissions trong access snapshot
  4. ZodValidationPipe  — validate body/query/param theo DTO zod
  5. IdempotencyInterceptor — chỉ với method ghi + header Idempotency-Key
  6. Controller → Service → Prisma / CacheService / StorageService / QueueService / AuditService
  7. ResponseEnvelopeInterceptor — bọc kết quả vào { data, meta? }
  ▼
AllExceptionsFilter / Fastify error & notFound handler → { error: { code, message, details?, requestId } }
  ▼
onResponse hook: ghi metrics (http_requests_total, http_request_duration_seconds) + log JSON "request completed"
  ▼
Client (luôn có header x-request-id)
```

Ghi chú:

- **AsyncLocalStorage**: `requestContext` lưu `requestId`, `userId`, `ip`, `userAgent`, `startedAt`. Pino `mixin` tự thêm `requestId`/`userId` vào mọi log; `AuditService` lấy `requestId`, `ip`, `userAgent` từ context nếu caller không truyền tường minh.
- **`@Public()`** không có nghĩa là bỏ qua auth hoàn toàn: nếu request có Bearer hợp lệ, `AuthGuard` vẫn gắn user (dùng cho rate limit theo user id và idempotency scope theo actor); token không hợp lệ trên endpoint public bị bỏ qua và xử lý như anonymous.
- **Guard thứ tự**: AuthGuard chạy trước RateLimitGuard để bucket `auth` có thể key theo user id khi token hợp lệ, fallback IP. Các endpoint `@SkipRateLimit()` gồm `/health`, `/health/ready`, `/metrics`.
- **Ngoại lệ nằm ngoài Nest** (route không tồn tại, JSON hỏng, `Content-Type` không hỗ trợ): do Fastify `setNotFoundHandler` / `setErrorHandler` trả cùng envelope với `requestId`.
- **Các endpoint trả raw** (`/health`, `/health/ready`, `/metrics`) dùng `@Res()` để không bị bọc envelope.

### 3.1. Error mapping

`src/common/filters/error-mapper.ts` ánh xạ theo thứ tự:

1. `AppError` → giữ nguyên `status`, `code`, `message`, `details`, `headers` (ví dụ `Retry-After` cho 429).
2. `ZodValidationException` / lỗi zod → `400 VALIDATION_ERROR` với `details: [{ path, code, message }]`.
3. `HttpException` của Nest → status/code tương ứng.
4. Lỗi Fastify có `statusCode` (body quá lớn → `413 PAYLOAD_TOO_LARGE`, sai media type → `415 UNSUPPORTED_MEDIA_TYPE`, JSON hỏng → `400 BAD_REQUEST`...).
5. Lỗi Prisma đã biết: `P2002` → `409 CONFLICT`, `P2025` → `404 NOT_FOUND`, `P2003` → `409 CONFLICT`.
6. Còn lại → `500 INTERNAL_ERROR`, message `Internal server error`; chi tiết lỗi chỉ ghi log kèm `requestId`, không trả cho client.

Mức log: 4xx → `warn`, 5xx → `error`.

## 4. Xác thực, phân quyền & audit

### 4.1. Access token

- JWT ký HS256 bằng `JWT_ACCESS_SECRET`, TTL `JWT_ACCESS_TTL_SEC` (mặc định 900s), kiểm tra `iss`/`aud`, payload có `sub`, `email`, `roles`, `typ: "access"`.
- Mỗi request cần xác thực đều tra **access snapshot** (`roles`, `permissions`, `active`) của user qua `AccessControlService`, cache Redis key `<prefix>:perm:user:<userId>` TTL `PERMISSIONS_CACHE_TTL_SEC` (mặc định 60s). Nhờ vậy:
  - token của user bị xóa/vô hiệu hóa bị từ chối ngay (`401 INVALID_TOKEN` nếu user không tồn tại/đã xóa mềm, `403 ACCOUNT_DISABLED` nếu status `DISABLED`), không phụ thuộc TTL token;
  - thay đổi role/permission có hiệu lực ngay lập tức vì service ghi dữ liệu chủ động xóa cache snapshot liên quan;
  - JWT vẫn không cần query DB trực tiếp cho role/permission (chỉ Redis snapshot, fallback DB khi miss).
- User có role `admin` nhận toàn bộ permission trong `ALL_PERMISSIONS` (kể cả permission thêm mới trong tương lai); role khác nhận hợp nhất permission của các role được gán, đã sắp xếp.

### 4.2. Refresh token

- Refresh token là chuỗi random 32 byte (opaque), **chỉ lưu SHA-256 hash** trong bảng `refresh_tokens` (không lưu plaintext).
- Mỗi lần đăng nhập tạo một `familyId` mới. Refresh thành công sẽ:
  1. trong transaction: đánh dấu token cũ `revokedAt`, `replacedById` (có điều kiện `revokedAt: null` để chống race),
  2. tạo token mới cùng `familyId`, cùng TTL `JWT_REFRESH_TTL_SEC`,
  3. cấp access token mới.
- **Tái sử dụng token đã revoke** (kể cả khi race làm bước rotate thất bại): thu hồi toàn bộ token chưa revoke của `familyId`, ghi audit `auth.refresh_reuse` (resourceType `session`), trả `401 REFRESH_TOKEN_REUSE_DETECTED`.
- `logout` thu hồi token cụ thể (idempotent, body rỗng vẫn trả 204); `logout-all` thu hồi toàn bộ refresh token của user và ghi audit `auth.logout_all`.
- Xóa mềm user (`DELETE /users/:id`) trong transaction đặt `deletedAt`, `status=DISABLED` và thu hồi mọi refresh token; đăng nhập sau đó trả `401 INVALID_CREDENTIALS`.

### 4.3. RBAC

- Permission chuẩn: `users:read`, `users:write`, `users:delete`, `roles:read`, `roles:write`, `files:read`, `files:write`, `files:delete`, `audit:read`.
- Role hệ thống: `admin` (mọi permission), `user` (`files:*`). Role tùy chỉnh được CRUD; role hệ thống không sửa/xóa được (`409 SYSTEM_ROLE_PROTECTED`); role đang được gán không xóa được (`409 ROLE_IN_USE`).
- Khi cập nhật/xóa role hoặc đổi role/status của user, hệ thống xóa cache snapshot của các user bị ảnh hưởng (`AccessControlService.invalidateUser`).
- Guard `PermissionsGuard` kiểm tra user có **tất cả** permission được khai báo bởi `@RequirePermissions(...)`.

### 4.4. Audit

`AuditService.record` ghi các hành động quan trọng: `auth.login`, `auth.logout_all`, `auth.refresh_reuse`, `user.create`, `user.update`, `user.delete`, `role.create`, `role.update`, `role.delete`, `file.upload`, `file.delete`. Bản ghi gồm actor, action, resourceType/Id, metadata (đã `redactSensitive`), IP, userAgent và `requestId` từ request context. Ghi audit là best-effort: nếu ghi DB lỗi thì log cảnh báo, không làm hỏng request nghiệp vụ.

## 5. Module boundaries

```text
src/common      → không phụ thuộc module/infra nào (helpers, errors, decorators, envelope, logger interface)
src/config      → schema env zod, APP_ENV token
src/infra       → chỉ phụ thuộc common/config; không import src/modules
  cache · redis · lock · rate-limit · idempotency · prisma · queue · mail · storage · logger · metrics · health
src/modules     → phụ thuộc common/config/infra + public barrel của module khác (không import nội bộ)
  audit  ← được auth/users/roles/files dùng để ghi log
  roles  → AccessControlService (access snapshot + cache permission), RolesController
  auth   → AuthService, TokenService, AuthGuard, PermissionsGuard, AuthController
  users  → UsersService, UsersController (user CRUD, cache detail, soft delete, mail chào mừng)
  files  → FilesService, FilesController (upload/list/presign/delete mềm, sở hữu theo owner)
src/app.module.ts / src/bootstrap.ts → composition root
```

Quan hệ phụ thuộc chính:

- `AuthGuard` và `PermissionsGuard` dùng `AccessControlService` (module `roles`) và `TokenService` (module `auth`).
- `AuthService` dùng `AccessControlService`, `AuditService`, Prisma; `UsersService` dùng `AccessControlService`, `AuditService`, `CacheService`, `QueueService`, Prisma, password/scrypt helper; `RolesService` dùng `AccessControlService`, `AuditService`; `FilesService` dùng `StorageService`, `AuditService`, Prisma.
- Không có vòng phụ thuộc (ESLint `import-x/no-cycle`).

## 6. Cache, lock, rate limit, idempotency

### 6.1. Cache-aside (Redis)

`CacheService` cung cấp `get/set/del/getOrSet/delByPrefix`, key có prefix `CACHE_PREFIX`, JSON serialization. Mọi lỗi Redis được log cảnh báo và **suy giảm mềm** (get → `undefined`/miss, set/del bỏ qua) để request vẫn phục vụ được từ DB.

Các key nghiệp vụ:

| Key | TTL | Nguồn ghi | Invalidation |
| --- | --- | --- | --- |
| `<prefix>:perm:user:<userId>` | `PERMISSIONS_CACHE_TTL_SEC` (60s) | `AccessControlService.getAccessSnapshot` (AuthGuard, PermissionsGuard, `/me`, AuthService) | `invalidateUser` khi PATCH user đổi `roles`/`status`, DELETE user; `invalidateRoleHolders` (xóa từng user giữ role) khi PATCH role; helper `invalidateAll` có sẵn khi cần xóa theo prefix |
| `<prefix>:users:detail:<userId>` | `CACHE_TTL_SEC` (30s) | `UsersService.findOne` (header `x-cache: HIT/MISS`) | `UsersService.update` và `UsersService.remove` xóa key |

`delByPrefix` dùng `SCAN` + `MATCH` (escape ký tự glob) + `DEL` theo lô, không dùng `KEYS`.

### 6.2. Distributed lock

`LockService` (module `LockModule`) cung cấp `acquire` (SET NX PX, có retry tùy chọn), `extend` và `release` bằng Lua script kiểm tra đúng token của owner, và `withLock` (throw `409 LOCK_NOT_ACQUIRED` nếu không lấy được, luôn release trong `finally`). Đây là primitive dùng chung cho các nghiệp vụ cần loại trừ lẫn nhau (ví dụ job/cleanup về sau); luồng đăng nhập/refresh hiện dùng transaction điều kiện trong Postgres, còn idempotency dùng khóa nguyên tử riêng trong Redis.

### 6.3. Rate limiting

`RateLimitGuard` áp dụng cho toàn bộ request trừ khi có `@SkipRateLimit()`:

- Bucket `auth` cho path bắt đầu bằng `/api/v1/auth` với rule `RATE_LIMIT_AUTH_MAX` / `RATE_LIMIT_AUTH_WINDOW_SEC`; bucket `default` cho phần còn lại với `RATE_LIMIT_MAX` / `RATE_LIMIT_WINDOW_SEC`.
- Identifier là `request.user?.id ?? request.ip` (AuthGuard chạy trước nên token hợp lệ được tính theo user).
- `RateLimitService.consume` chạy Lua script fixed-window trên Redis (`INCR` + `PEXPIRE` khi tạo key), trả `count`, TTL còn lại; guard gắn `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset` lên mọi response; vượt ngưỡng → `429 RATE_LIMITED` kèm `Retry-After`.
- Redis lỗi → **fail-open** (cho request đi tiếp và log cảnh báo) để rate limit không trở thành điểm lỗi duy nhất; đánh đổi này được nêu trong runbook.

### 6.4. Idempotency

`IdempotencyInterceptor` áp dụng cho `POST`, `PUT`, `PATCH`, `DELETE` khi có header `Idempotency-Key` (tối đa 255 ký tự):

- Scope = `${method} ${route pattern}:${actor}`; Redis key = `<prefix>:idem:<sha256(scope + ":" + key)>`; payload fingerprint = HMAC/sha256 của body.
- `begin`: SET NX PX với giá trị `in_progress` (gồm `requestHash`, `token`):
  - thắng → trả `{ kind: 'acquired' }`, request được xử lý; khi handler trả kết quả, `complete` ghi trạng thái `completed` kèm response envelope bằng Lua script chỉ khi token còn khớp; nếu handler ném lỗi, `abort` xóa key bằng Lua script (chỉ khi token khớp) để client thử lại.
  - key đã `completed`: cùng `requestHash` → replay body đã lưu + header `idempotency-replayed: true`; khác payload → `409 IDEMPOTENCY_KEY_REUSED`.
  - key đang `in_progress`: khác payload → `409 IDEMPOTENCY_KEY_REUSED`; cùng payload → `409 IDEMPOTENCY_IN_PROGRESS`.
  - bản ghi hỏng → xóa và thử lại; Redis lỗi → bỏ qua bảo vệ replay (`kind: 'pass'`), log cảnh báo.
- TTL: khóa in-progress `IDEMPOTENCY_LOCK_TTL_SEC` (60s), kết quả hoàn tất `IDEMPOTENCY_TTL_SEC` (24h).
- Interceptor bọc ngoài `ResponseEnvelopeInterceptor`, nên body lưu lại đã ở dạng envelope `{ data, meta? }`.

## 7. Queue & mail

- Enqueue: `UsersService.create` đẩy job `send-mail` vào queue `mail` (BullMQ) sau khi tạo user thành công, thông qua `QueueService.enqueueMail`. Nếu Redis/queue lỗi, lỗi được log mức error nhưng không rollback việc tạo user.
- Job options mặc định: `attempts: 3`, backoff exponential 1000ms, giữ 100 job completed gần nhất và 500 job failed gần nhất để điều tra.
- Worker riêng (`src/worker.ts`): `Worker` BullMQ với concurrency 5, gọi `createMailProcessor(mailService)` → `MailService.send` (nodemailer). Worker log `completed`/`failed`, đóng worker + Nest context khi nhận `SIGTERM`/`SIGINT`.
- `MailService` hỗ trợ transport `smtp` (requireTLS khi không dùng implicit TLS) hoặc `json` (không gửi mạng, dùng cho test/local).
- Ứng dụng API cũng có thể chạy không cần worker cho các luồng không phụ thuộc mail.

## 8. Files & storage

- Upload một file mỗi request qua multipart field `file`, giới hạn `MAX_UPLOAD_BYTES` ở cả Fastify multipart và service (rỗng → `400 BAD_REQUEST`; quá cỡ → `413 PAYLOAD_TOO_LARGE`).
- Tên file được sanitize (bỏ path/control char/ký tự lạ, giới hạn 200 ký tự), object key `files/<ownerId>/<uuid>-<filename>`; object được ghi lên S3/MinIO trước, sau đó tạo bản ghi DB; nếu tạo DB lỗi thì best-effort xóa object vừa ghi rồi ném lại lỗi ban đầu.
- File luôn được truy cập theo `ownerId` của user hiện tại (không có endpoint xem file của người khác). Download trả presigned URL có thời hạn `S3_PRESIGN_EXPIRES_SEC`.
- Xóa là soft delete (`deletedAt`), object vẫn giữ trên storage đối với luồng này; audit `file.upload`/`file.delete`.

## 9. Graceful shutdown & vòng đời tiến trình

- `app.enableShutdownHooks()` để Nest gọi `onModuleDestroy` của các provider khi nhận tín hiệu dừng (Docker gửi `SIGTERM` qua `dumb-init`): `PrismaService.$disconnect`, `RedisService.quit/disconnect`, `QueueService.queue.close()`, `MailService.transport.close()`.
- `RedisService` khởi tạo với `lazyConnect`, `enableOfflineQueue: false`, `maxRetriesPerRequest: 2`; nếu Redis không sẵn sàng lúc khởi động, ứng dụng vẫn lên và chạy ở chế độ suy giảm (cache/rate limit fail-open, readiness báo `redis: down`, các luồng cần Redis như đồng bộ có thể lỗi).
- Worker bắt `SIGTERM`/`SIGINT`, gọi `worker.close()` (đợi job đang chạy xong theo cơ chế BullMQ) rồi đóng Nest context.
- Docker runtime dùng `dumb-init` làm PID 1 để forward tín hiệu và dọn zombie; healthcheck gọi `/health`.

## 10. Observability

- **Logs**: pino JSON ra stdout (`LOG_PRETTY=false` ở production); mỗi log line có `requestId` (và `userId` nếu đã xác thực). Redact tự động các trường `password`, `passwordHash`, `refreshToken`, `accessToken`, `token`, `authorization`, cookie... Một số log thêm trường nghiệp vụ như `method`, `url`, `statusCode`, `durationMs`, `err`.
- **Health**: `/health` trả version, uptime, timestamp; `/health/ready` chạy song song `SELECT 1` trên Postgres và `PING` trên Redis, trả `503` nếu bất kỳ dependency nào `down`.
- **Metrics**: `prom-client` registry riêng gồm default metrics (CPU, memory, event loop, GC...), gauge `app_info{name,version}`, counter `http_requests_total{method,route,status_code}`, histogram `http_request_duration_seconds{method,route,status_code}` (buckets 5ms–10s). `route` lấy từ route pattern của Fastify (không dùng URL thô) để tránh nhãn cardinality cao. `/metrics` có thể bảo vệ bằng `METRICS_TOKEN` (so sánh timing-safe).
- **Audit**: bảng `audit_logs` có index thời gian/actor/action; truy vấn qua `GET /api/v1/audit-logs`.

## 11. Chiến lược scale

### 11.1. API layer

- API stateless: thêm/bớt instance sau load balancer; không cần sticky session vì access token nằm ở header, refresh token tra Postgres, rate limit/idempotency/cache dùng chung Redis.
- Chạy sau reverse proxy/LB: bật `TRUST_PROXY=true` để `request.ip` đúng (dùng cho rate limit bucket auth theo IP trước khi có user và cho audit).
- Tắt hoặc hạn chế `/docs` ở production (`SWAGGER_ENABLED=false`); bảo vệ `/metrics` bằng `METRICS_TOKEN` hoặc network policy.

### 11.2. Database

- Với nhiều instance API/worker, dùng **PgBouncer** (transaction pooling) phía trước Postgres để giảm số connection; cấu hình `DATABASE_URL` thêm `?pgbouncer=true&connection_limit=<n>` và giới hạn `connection_limit` theo tổng capacity của PgBouncer. Lưu ý với transaction pooling: không dùng prepared statements/session-level features không tương thích; migration phải chạy qua kết nối trực tiếp tới Postgres (không qua PgBouncer transaction pool) trong job migrate.
- Index hiện có: `users(created_at, id)`, `refresh_tokens(user_id)`, `refresh_tokens(family_id)`, `refresh_tokens(expires_at)`, `audit_logs(created_at)`, `audit_logs(actor_id)`, `audit_logs(action)`, `files(owner_id, created_at, id)`; unique index `users(email)`, `refresh_tokens(token_hash)`, `files(object_key)`, `roles(name)`, `permissions(action)`.
- Đọc nhiều: có thể thêm read replica cho các truy vấn đọc (audit list, user list) khi cần; ghi vẫn qua primary.
- Dọn dữ liệu: refresh token hết hạn, audit log cũ và file đã xóa mềm nên có job định kỳ (chưa triển khai sẵn) — xem mục 13.

### 11.3. Redis & queue

- Redis là shared state cho cache/rate limit/idempotency/lock/queue: dùng Redis HA (Sentinel hoặc managed Redis) và bật persistence (`appendonly yes` + backup) cho môi trường thật. Có thể tách logical DB hoặc instance riêng cho queue nếu tải lớn.
- Worker scale độc lập theo độ sâu queue `mail`; tăng concurrency hoặc số replica worker.

### 11.4. Files

- Object storage (S3/MinIO) nằm ngoài tiến trình; upload đi qua API (stream buffer giới hạn `MAX_UPLOAD_BYTES`). Khi file lớn/hiệu năng cao, chuyển sang presigned PUT trực tiếp từ client và chỉ lưu metadata ở API (xem mục 13).

### 11.5. Tuning & giới hạn hiện tại

- Rate limit và idempotency đều dựa vào Redis Lua atomic; tránh dùng chung Redis với workload nặng khác.
- Response cache chỉ ở mức chi tiết user và access snapshot; list user/audit/files luôn đọc DB với limit ≤ 100 (cursor pagination cho users, offset pagination cho audit).
- Chưa có circuit breaker/retry tự động tới DB/Redis ở tầng ứng dụng; retry helper có sẵn (`src/common/helpers/retry.helper.ts`) cho tác vụ tùy chọn.

## 12. Pipeline triển khai

1. PR/push `main`: CI (`ci.yml`) chạy quality, unit, coverage, integration, e2e, build, security (audit, gitleaks, Trivy fs) + CodeQL (`codeql.yml`).
2. Push `main`/tag `v*.*.*`: `cd.yml` verify → build image đa kiến trúc (amd64 + arm64) và push **theo digest** lên GHCR → Trivy scan digest (gate CRITICAL/HIGH, bỏ qua unfixed) → promote digest sang tag branch/semver/sha/latest → migrate DB → deploy → smoke test `/health` + `/health/ready`.
3. Main → staging; tag `v*` → production (environment `production` có thể yêu cầu reviewer). Migrations chạy trước deploy (forward-only), deploy dùng image digest bất biến.
4. Semantic-release tạo tag + CHANGELOG + GitHub release trên `main` sau khi promote thành công.

Chi tiết secrets/vars, rollback và vận hành: [RUNBOOK.md](RUNBOOK.md).

## 13. Định hướng mở rộng

Các phần dưới đây **chưa được triển khai** trong base này; kiến trúc hiện tại được chuẩn bị để bổ sung không phá vỡ module boundary:

- **WebSocket**: thêm gateway Nest (socket.io/ws) với Redis adapter để scale nhiều instance; dùng chung AuthGuard/TokenService bằng cách verify access token ở handshake; không dùng chung `requestContext` HTTP mà tạo context riêng cho socket.
- **GraphQL**: bọc cùng service layer theo module (code-first hoặc schema-first), tận dụng guard/permission hiện có; tránh bỏ qua idempotency/rate limit bằng cách áp dụng ở tầng resolver hoặc gateway.
- **Multi-tenancy**: thêm `tenantId` vào bảng nghiệp vụ + composite index, tenant context lấy từ subdomain/JWT claim; Prisma middleware/extension hoặc tenant-scoped repository; Redis key và BullMQ job phải chứa tenant; kiểm thử isolation.
- **Transactional outbox**: bảng `outbox` ghi cùng transaction với nghiệp vụ, publisher/worker đẩy sự kiện ra queue thay vì enqueue trực tiếp như `UsersService.create` hiện tại; đảm bảo at-least-once + idempotent consumer.
- **OAuth/SSO/2FA**: thêm bảng identity liên kết (provider, subject), luồng OAuth2/OIDC qua `passport` hoặc tự triển khai; TOTP/WebAuthn cho 2FA với recovery codes; refresh token family hiện tại dùng lại được cho phiên.
- **API keys**: bảng `api_keys` (hash key, scope, expiresAt, lastUsedAt), guard xác thực song song Bearer JWT, rate limit/idempotency scope theo key id; không cấp access token.
- **L1 cache**: cache in-memory (LRU + TTL ngắn) trước Redis cho access snapshot; cần cơ chế invalidation qua Redis Pub/Sub để đồng bộ giữa các instance; chấp nhận độ trễ ngắn.
- **Kubernetes/Helm**: chart Deployment API + worker, Service, Ingress, HPA theo CPU/RPS, PodDisruptionBudget, ConfigMap/Secret, migration Job (hoặc initContainer), probes dùng `/health` và `/health/ready`, securityContext non-root/readOnlyRootFilesystem, NetworkPolicy.
- **i18n**: kho message theo locale (ví dụ `Accept-Language`), dịch error message/template mail; giữ `error.code` ổn định làm khóa dịch; không thay đổi envelope.
- **Presigned upload trực tiếp**: client xin presigned PUT/POST từ API, upload trực tiếp lên S3/MinIO, sau đó gọi API confirm metadata; giảm tải băng thông và bộ nhớ API.
- **Job định kỳ**: cleanup refresh token hết hạn, audit log cũ, file soft-deleted (xóa object + hard delete), thống kê; dùng BullMQ repeatable jobs và LockService để tránh chạy trùng.
