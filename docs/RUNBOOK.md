# Runbook vận hành — base-be

Tài liệu dành cho người trực vận hành/triển khai. Mọi lệnh ví dụ dùng `docker compose` cho môi trường dev; với production hãy thay bằng orchestrator/secret manager tương ứng.

## 1. Kiến trúc triển khai & tiến trình

- **API** (`node dist/main.js`, cổng 3000, non-root user `node`, PID 1 là `dumb-init`): xử lý HTTP, stateless.
- **Worker** (`node dist/worker.js`, cùng image): xử lý queue `mail` (BullMQ), concurrency 5.
- **Phụ thuộc**: PostgreSQL 16 (dữ liệu bền vững), Redis 7 (cache, rate limit, idempotency, lock, BullMQ + access snapshot), S3/MinIO (file), SMTP (mail).
- **Bất biến khi deploy**: image luôn được deploy theo digest đã quét Trivy; migrations chạy trước khi deploy API/worker.

Thứ tự khởi động khuyến nghị: Postgres → Redis → (migrate) → API + worker → reverse proxy/LB.

### Probes & endpoints

| Endpoint | Mục đích | Kỳ vọng |
| --- | --- | --- |
| `GET /health` | Liveness — không chạm dependency | `200`, JSON `{ status: "ok", version, uptimeSeconds, timestamp }` |
| `GET /health/ready` | Readiness — `SELECT 1` + Redis `PING` | `200` `{ status: "ok", checks: { database: "up", redis: "up" } }`; ngược lại `503` `{ status: "error", checks: {...} }` |
| `GET /metrics` | Prometheus scrape | `200` text; nếu đặt `METRICS_TOKEN` phải gửi `Authorization: Bearer <token>` |
| `GET /docs`, `/docs-json` | Swagger | Chỉ nên bật ở dev/staging hoặc bảo vệ ở gateway |

Liveness/readiness đã bỏ qua rate limit (`@SkipRateLimit`), phù hợp cho LB/K8s probe. Lưu ý: nếu Redis chết, readiness trả `503` để LB ngừng gửi traffic mới; nếu LB vẫn route, API vẫn phục vụ phần lớn request ở chế độ suy giảm (xem mục 4).

### Graceful shutdown

API bật `enableShutdownHooks()`, đóng Prisma/Redis/BullMQ/nodemailer transport khi nhận `SIGTERM`. Worker đóng BullMQ worker (đợi job hiện tại) rồi đóng Nest context. Khi triển khai, nên gửi `SIGTERM`, chờ tối đa 20–30 giây (ít nhất bằng thời gian xử lý request/job bình thường) trước khi `SIGKILL`; rút instance khỏi LB trước khi dừng.

## 2. Cấu hình CI/CD (secrets & variables)

Workflow `.github/workflows/cd.yml` dùng GitHub Environments `staging` và `production` (khuyến nghị bật required reviewers cho `production`).

### Secrets

| Secret | Environment | Mô tả |
| --- | --- | --- |
| `STAGING_DATABASE_URL` | staging | Chuỗi kết nối Postgres trực tiếp (không qua PgBouncer transaction pool) để chạy `prisma migrate deploy`. |
| `PROD_DATABASE_URL` | production | Như trên cho production. |
| `STAGING_DEPLOY_HOST`, `STAGING_DEPLOY_USER`, `STAGING_DEPLOY_SSH_KEY` | staging | Thông tin SSH để deploy template pull image và chạy container. |
| `PROD_DEPLOY_HOST`, `PROD_DEPLOY_USER`, `PROD_DEPLOY_SSH_KEY` | production | Như trên cho production. |
| `RELEASE_TOKEN` (tùy chọn) | repository | PAT (contents: write) để tag do semantic-release tạo kích hoạt được workflow CD production; nếu bỏ trống dùng `GITHUB_TOKEN` (tag tạo bởi `GITHUB_TOKEN` không kích hoạt workflow khác). |
| `GITLEAKS_LICENSE` (tùy chọn) | repository | Cần cho gitleaks-action nếu repo thuộc tổ chức/tổ chức tư nhân theo yêu cầu của action. |

### Variables

| Variable | Environment | Mô tả |
| --- | --- | --- |
| `STAGING_APP_URL`, `PROD_APP_URL` | staging / production | Base URL public dùng cho smoke test (`/health`, `/health/ready`). |
| `STAGING_ENV_FILE`, `PROD_ENV_FILE` | staging / production | Đường dẫn file env trên deploy host (ví dụ `/etc/base-be/staging.env`) chứa toàn bộ biến runtime, quyền `600`. |

### Deploy template lưu ý

Job deploy hiện dùng `appleboy/ssh-action` để `docker pull` theo digest, thay container `base-be` (cổng 3000) và `base-be-worker`, sau đó `docker image prune -f`. Nếu dùng Kubernetes/ECS/systemd, thay step SSH bằng `kubectl set image`/service update tương ứng nhưng giữ nguyên thứ tự: migrate → rollout → smoke → rollback guidance. File env trên server phải chứa secret runtime (JWT secret, DB URL dùng hostname nội bộ, Redis URL, S3 key, SMTP, `TRUST_PROXY`, `SWAGGER_ENABLED`, `METRICS_TOKEN`...).

### Luồng CD

1. `verify`: lint, typecheck, `pnpm test:cov` (ngưỡng coverage).
2. `build-image`: buildx `linux/amd64,linux/arm64`, push **theo digest** lên GHCR (`ghcr.io/<owner>/<repo>`), cache GHA.
3. `image-scan`: Trivy scan đúng digest, fail nếu có lỗ hổng CRITICAL/HIGH còn hiệu lực (bỏ qua unfixed).
4. `promote`: tạo tag branch/sha (và semver/latest khi tag) trỏ vào digest đã quét bằng `docker buildx imagetools create`.
5. `migrate-staging`/`migrate-production` → `deploy-*` → `smoke-*` (kiểm tra `"status":"ok"` của cả liveness và readiness, ghi hướng dẫn rollback vào job summary).
6. `release` (chỉ trên `main`): semantic-release tạo tag, CHANGELOG.md, package.json version, GitHub Release.

## 3. Logging & retention

- Ứng dụng ghi log **JSON ra stdout/stderr** (pino) khi `LOG_PRETTY=false`. Mỗi dòng có `requestId`, `userId` (nếu đã xác thực), `level`, `time`, `msg`, metadata. Các field nhạy cảm (`password`, `passwordHash`, `refreshToken`, `accessToken`, `token`, `authorization`, cookie...) được redact thành `[REDACTED]`; `AuditService` redact metadata đệ quy trước khi lưu DB.
- `LOG_LEVEL` mặc định `info`; dùng `debug`/`trace` tạm thời khi điều tra (lưu ý tăng lượng log). Production nên `LOG_LEVEL=info` hoặc `warn` và **không** bật `LOG_PRETTY`.
- **Xoay vòng log**:
  - Docker Compose dev đã cấu hình `json-file` với `max-size: 10m`, `max-file: 3` cho từng service (tổng tối đa ~30MB/service).
  - Production: không dựa vào file trong container; dùng Docker `json-file` có giới hạn làm fallback, đồng thời đẩy stdout sang hệ thống tập trung (Fluent Bit/Vector → Loki/Elastic/Cloud Logging) theo driver `awslogs`/`gcplogs`/`fluentd` hoặc agent sidecar/DaemonSet. Khi dùng Docker daemon mặc định, cấu hình `/etc/docker/daemon.json`:

    ```json
    {
      "log-driver": "json-file",
      "log-opts": { "max-size": "50m", "max-file": "5" }
    }
    ```

    sau đó restart Docker hoặc tạo lại container để áp dụng.
  - Retention khuyến nghị: log ứng dụng 14–30 ngày (tùy chi phí/tuân thủ); **audit log trong Postgres giữ lâu hơn** (6–12 tháng hoặc theo yêu cầu) và không xoay vòng bằng log file. Log CI/CD (GitHub Actions) giữ mặc định 90 ngày; artifact `coverage-report` 14 ngày, `dist` 7 ngày.
- Log quan trọng cần biết: `"HTTP server listening"`, `"request completed"` (method/url/statusCode/durationMs/requestId), `"request failed"`/`"request rejected"` (kèm `err`), `"Redis connection error"`, `"Redis is unavailable at startup; continuing in degraded mode"`, `"rate limit check failed; allowing request"`, `"idempotency store unavailable; processing without replay protection"`, `"mail enqueue failed"`, `"mail job failed"`, `"health check: database is down"`, `"health check: redis is down"`.
- Điều tra một request cụ thể: lấy `x-request-id` từ response hoặc báo lỗi client → tìm log theo `requestId` → đối chiếu bản ghi `audit_logs.request_id` (nếu là hành động được audit).

## 4. Redis degradation (suy giảm khi Redis lỗi)

### 4.1. Hành vi từng thành phần khi Redis không sẵn sàng

| Thành phần | Hành vi | Ảnh hưởng |
| --- | --- | --- |
| `RedisService` khởi động | `lazyConnect`, không offline queue, `maxRetriesPerRequest: 2`; nếu connect lỗi → log cảnh báo, app **vẫn lên** | Không crash loop vì Redis |
| Cache (`CacheService`) | Mọi lỗi get/set/del bị catch, log warn, trả `undefined`/bỏ qua | Request chậm hơn (đọc DB), `x-cache` luôn `MISS`; dữ liệu vẫn đúng |
| Access snapshot (`AccessControlService`) | Cache miss → load từ Postgres | Auth/RBAC vẫn hoạt động; tăng tải DB |
| Rate limit (`RateLimitService`) | Lỗi Lua → **fail-open** (cho request), log warn | Mất lớp chống brute force/abuse trong thời gian Redis lỗi |
| Idempotency (`IdempotencyService`) | Lỗi store → `kind: 'pass'`, xử lý như không có key, log warn | Client retry có thể gây xử lý trùng cho request ghi |
| Lock (`LockService`) | `acquire` trả `null`/`withLock` ném `409 LOCK_NOT_ACQUIRED` | Tác vụ cần lock thất bại an toàn (không chạy trùng) |
| Queue (`QueueService`) | `enqueueMail` lỗi → log error, **không** ném lỗi lên nghiệp vụ | User vẫn được tạo nhưng mail chào mừng có thể không được enqueue |
| Worker (`src/worker.ts`) | BullMQ Worker mất kết nối sẽ thử kết nối lại theo Redis client; job chưa xong có thể được xử lý lại khi Redis trở lại (tùy trạng thái đã lưu AOF) | Mail có thể trễ; cần đảm bảo mail processor idempotent ở mức chấp nhận được (gửi mail) |
| Readiness | `PING` lỗi → `checks.redis = down`, HTTP `503` | LB/K8s ngừng route traffic mới tới instance nếu probe được dùng đúng |

**Tóm tắt**: khi Redis chết, API vẫn đọc/ghi dữ liệu nghiệp vụ bình thường (DB là nguồn sự thật), nhưng mất rate limit, idempotency, cache và mail queue; readiness báo lỗi để giảm tải. Đây là thiết kế fail-open có chủ đích — điều tra ngay vì cửa sổ không được bảo vệ.

### 4.2. Kiểm tra & khôi phục

```bash
# Kiểm tra nhanh
docker compose exec redis redis-cli -a dev-redis-password --no-auth-warning PING
curl -i http://localhost:3000/health/ready

# Xem log API/worker liên quan Redis
docker compose logs --tail=200 app worker | grep -i redis

# Khởi động lại Redis (giữ AOF volume)
docker compose restart redis
# hoặc nếu container lỗi:
docker compose up -d --force-recreate redis

# Kiểm tra AOF load khi start
docker compose logs --tail=100 redis
```

Sau khi Redis trở lại:

1. `PING` phải trả `PONG`; `/health/ready` trả `200`.
2. Kiểm tra key queue mail (`bull:mail:*`) và độ sâu queue (BullMQ dashboard hoặc `redis-cli LLEN bull:mail:wait` / `ZCARD bull:mail:delayed`). Worker sẽ tự tiêu thụ job còn trong AOF; theo dõi log worker `mail job completed`/`mail job failed`.
3. Nếu Redis bị mất dữ liệu hoàn toàn (AOF hỏng/volume mới): cache/access snapshot tự làm mới; rate limit window reset (chấp nhận được); idempotency key mất → nên thông báo cho client retry an toàn hoặc kiểm tra nghiệp vụ có dấu hiệu trùng; job mail đang chờ bị mất → đối chiếu audit `user.create` gần đây nếu cần gửi bù.
4. Chỉ xóa key lock bị treo khi chắc chắn không còn tiến trình giữ lock (lock có TTL ngắn nên thường tự hết):

   ```bash
   # Liệt kê (không xóa mù) các key lock/idempotency in-progress
   docker compose exec redis redis-cli -a dev-redis-password --no-auth-warning \
     --scan --pattern 'base-be:lock:*'
   ```

5. Sự cố tái diễn → chuyển sang Redis HA (managed Redis/Sentinel), bật persistence + backup, cảnh báo `redis_up == 0` và độ trễ Redis.

## 5. Backup & restore

Nguyên tắc: **DB là nguồn sự thật bền vững** (users, roles, permissions, refresh_tokens, audit_logs, files metadata), S3/MinIO chứa file gốc, Redis chủ yếu là trạng thái tạm/queue, file cấu hình/env lưu trong secret manager.

### 5.1. PostgreSQL

Backup logic (chạy từ host có `pg_dump`, hoặc cron job/sidecar):

```bash
# Backup nén định dạng custom (khuyến nghị)
docker compose exec -T postgres pg_dump -U postgres -d base_be -Fc > "backups/base_be_$(date +%Y%m%dT%H%M%SZ).dump"

# Backup schema + data dạng SQL thuần (dễ đọc)
docker compose exec -T postgres pg_dump -U postgres -d base_be --no-owner > "backups/base_be_$(date +%Y%m%dT%H%M%SZ).sql"
```

- Lịch khuyến nghị: hằng ngày (managed Postgres nên bật automated backup + PITR/WAL archiving; RPO ≤ 15 phút, RTO ≤ 1 giờ tùy yêu cầu). Giữ 7 bản daily + 4 bản weekly + 12 bản monthly; mã hóa tại nơi lưu (S3 SSE/KMS), lưu khác vùng nếu cần.
- Trước mỗi migration có thay đổi dữ liệu lớn: chạy backup thủ công và ghi lại timestamp.

Restore (kịch bản diễn tập trên môi trường tạm, hoặc khi sự cố):

```bash
# 1) Dừng API/worker để tránh ghi trong lúc restore
docker compose stop app worker

# 2) Tạo DB sạch (hoặc drop/recreate nếu thay thế hoàn toàn)
docker compose exec -T postgres createdb -U postgres base_be_restore

# 3) Restore bản custom
cat backups/base_be_YYYYMMDDTHHMMSSZ.dump | docker compose exec -T postgres pg_restore -U postgres -d base_be_restore --no-owner --clean --if-exists

# hoặc từ file SQL:
docker compose exec -T postgres psql -U postgres -d base_be_restore -f - < backups/base_be_YYYYMMDDTHHMMSSZ.sql

# 4) Kiểm tra tính toàn vẹn trước khi chuyển lưu lượng
docker compose exec -T postgres psql -U postgres -d base_be_restore -c '\dt'
docker compose exec -T postgres psql -U postgres -d base_be_restore -c 'SELECT count(*) AS users FROM users; SELECT count(*) AS audit_logs FROM audit_logs;'
docker compose exec -T postgres psql -U postgres -d base_be_restore -c 'SELECT migration_name, finished_at FROM _prisma_migrations ORDER BY finished_at DESC LIMIT 5;'

# 5) Trỏ DATABASE_URL sang DB mới (hoặc đổi tên DB) và khởi động lại app/worker
docker compose start app worker
curl -fsS http://localhost:3000/health/ready
```

Với managed Postgres: dùng point-in-time restore tạo instance mới, sau đó cập nhật `DATABASE_URL` trong secret manager và redeploy. Luôn kiểm tra `_prisma_migrations` khớp phiên bản code trước khi mở traffic; nếu backup cũ hơn schema code, cân nhắc deploy đúng phiên bản image tương ứng hoặc chạy `prisma migrate deploy` sau khi restore (nếu migration forward-compatible).

### 5.2. Redis

- Dev/compose bật AOF `appendonly yes`, `appendfsync everysec`; volume `redisdata` giữ `/data`.
- Production: dùng managed Redis có snapshot + AOF, hoặc `BGSAVE`/`BGREWRITEAOF` định kỳ và copy `dump.rdb`/`appendonlydir` ra ngoài:

  ```bash
  docker compose exec redis redis-cli -a dev-redis-password --no-auth-warning BGSAVE
  docker run --rm -v base-be_redisdata:/data -v "$PWD/backups:/backup" alpine \
    sh -c 'cp -a /data/dump.rdb /backup/redis_$(date +%Y%m%dT%H%M%SZ).rdb'
  ```

- Redis không phải nguồn sự thật cho dữ liệu người dùng; ưu tiên khôi phục nhanh (chấp nhận mất cache/rate limit) hơn là khôi phục chính xác từng key. Chỉ khôi phục snapshot khi cần giữ job mail đang chờ.

### 5.3. MinIO / S3

- Bật versioning (S3) hoặc chạy mirror định kỳ bảo vệ bucket `base-be-files`:

  ```bash
  docker compose run --rm minio-init mc alias set local http://minio:9000 minioadmin minioadmin
  docker compose run --rm minio-init mc mirror local/base-be-files /backup/base-be-files
  # restore: mc mirror /backup/base-be-files local/base-be-files
  ```

- File đã soft-delete vẫn còn object trên storage; chỉ xóa vĩnh viễn qua job dọn dẹp có kiểm soát sau khi đã backup.
- Khi restore metadata DB từ backup cũ hơn storage: object mồ côi (có object không có bản ghi) không gây lỗi; bản ghi trỏ tới object đã mất sẽ lỗi khi tải qua presigned URL — đối chiếu `files.object_key` với bucket nếu cần.

### 5.4. File env / secret

Lưu bản sao mã hóa trong secret manager/password manager của tổ chức, không lưu cạnh backup DB trên cùng máy không mã hóa. Ghi nhận lịch sử xoay secret (mục 7).

## 6. Horizontal scaling & PgBouncer

### 6.1. Scale API

- Chạy N replica API sau LB (ALB/Nginx/Ingress). Không cần sticky session: access token ở header, refresh token ở Postgres, rate limit/idempotency/cache ở Redis, không có state cục bộ.
- Bật `TRUST_PROXY=true` khi sau LB để lấy IP client đúng; đảm bảo LB gửi `X-Forwarded-For` tin cậy và không cho client giả mạo (chỉ tin proxy nội bộ).
- Cấu hình LB health check vào `/health` (liveness) và `/health/ready` (readiness, loại instance khi DB/Redis down).
- Tắt `SWAGGER_ENABLED`; đặt `METRICS_TOKEN` nếu scrape đi qua mạng nội bộ mở; giới hạn CORS đúng domain.
- Trước khi scale, rà soát connection tới Postgres: tổng connection = số instance API/worker × Prisma pool (mặc định `connection_limit` của Prisma phụ thuộc URL/cấu hình; nên đặt tường minh, ví dụ `?connection_limit=10`). Với nhiều instance, đặt PgBouncer phía trước.

### 6.2. PgBouncer

- Khuyến nghị chế độ **transaction pooling** phía trước Postgres; Prisma hỗ trợ qua tham số URL `pgbouncer=true` (tắt prepared statement cache không tương thích):

  ```text
  postgresql://app_user:<password>@pgbouncer:6432/base_be?schema=public&pgbouncer=true&connection_limit=10
  ```

- Lưu ý transaction pooling: không dùng `SET` session-level, advisory lock session-level, `LISTEN/NOTIFY`; các thao tác hiện tại của base-be (Prisma query/transaction ngắn) tương thích. `SELECT 1` trong readiness đi qua pool bình thường.
- **Migration** phải chạy với kết nối trực tiếp tới Postgres (cổng 5432), không qua PgBouncer transaction pool: job `migrate-*` trong CD dùng `STAGING_DATABASE_URL`/`PROD_DATABASE_URL` trỏ trực tiếp DB. Nếu bắt buộc đi qua PgBouncer, dùng pool `session` riêng cho migrate.
- Kích thước: `max_client_conn` của PgBouncer ≥ tổng connection các instance × `connection_limit`; `default_pool_size` nhỏ hơn `max_connections` Postgres trừ phần dành cho migrate/admin/monitoring (ví dụ Postgres 200 connection, PgBouncer pool 50–80, dành 10 cho admin).
- Giám sát: `SHOW POOLS`/`SHOW STATS` của PgBouncer, thời gian chờ connection, lỗi `too many clients` trong log Prisma/Postgres.

### 6.3. Scale worker & queue

- Worker tách riêng, scale theo số replica hoặc `WORKER_CONCURRENCY` (hiện hard-code 5 trong `src/worker.ts`; có thể chuyển thành env nếu cần).
- BullMQ đảm bảo mỗi job chỉ một worker nhận (Redis atomic); tăng worker khi `bull:mail:wait`/`active` tăng.
- Mail là tác vụ ra ngoài (SMTP) nên khi SMTP chậm, job retry tối đa 3 lần với backoff exponential 1s; theo dõi số job failed (`bull:mail:failed`) và log worker.

### 6.4. Scale Postgres & Redis

- Postgres: dùng managed/HA, backup/PITR, thêm read replica cho đọc nếu audit/user list nặng; thêm index theo query thực tế trước khi scale ngang.
- Redis: dùng HA (Sentinel/Cluster/managed), persistence + backup; cân nhắc tách queue sang instance riêng khi tải lớn.
- Zero-downtime deploy: migrations theo hướng **expand → migrate data → contract** để code cũ và mới chạy song song được; deploy API/worker mới trước khi bỏ cột/code cũ; dùng rolling update với readiness probe.

## 7. Xoay secret (secret rotation)

Nguyên tắc: mỗi secret có quy trình tạo mới → triển khai → xác minh → thu hồi giá trị cũ. Ghi lại thời điểm và người thực hiện.

### `JWT_ACCESS_SECRET`

- Xoay vòng làm **toàn bộ access token cũ mất hiệu lực ngay** (401 `INVALID_TOKEN`), nhưng refresh token là opaque lưu DB nên vẫn hợp lệ — client gọi `/auth/refresh` hoặc đăng nhập lại để nhận access token mới ký bằng secret mới.
- Trong lúc rolling deploy nhiều instance, instance cũ (secret cũ) và mới (secret mới) sẽ từ chối token của nhau → chấp nhận lỗi 401 ngắn hạn hoặc deploy đồng loạt/đặt secret mới trên tất cả instance cùng lúc, sau đó client tự refresh.
- Quy trình: tạo secret ≥ 32 ký tự ngẫu nhiên (`openssl rand -base64 48`) → cập nhật secret manager + file env → restart/redeploy tất cả API (và worker nếu cần) → theo dõi log 401 (`INVALID_TOKEN`/`TOKEN_EXPIRED`) → thông báo client refresh nếu cần. Không cần giữ secret cũ trừ khi có cơ chế verify đa key (hiện chưa hỗ trợ).

### `CURSOR_SECRET`

- Xoay vòng làm mọi cursor phân trang cũ trở nên không hợp lệ (`400 INVALID_CURSOR`); client đơn giản reset phân trang từ đầu. Nếu `CURSOR_SECRET` bỏ trống, giá trị dẫn xuất từ `JWT_ACCESS_SECRET`, nên xoay `JWT_ACCESS_SECRET` cũng vô hiệu hóa cursor cũ. Quy trình như trên.

### Mật khẩu PostgreSQL

- Khuyến nghị tạo user riêng cho app (không dùng `postgres`), cấp quyền tối thiểu; khi xoay: `ALTER ROLE app_user WITH PASSWORD '<new>'` → cập nhật `DATABASE_URL` (secret manager, env file, `STAGING/ PROD_DATABASE_URL` trong GitHub) → restart/redeploy API/worker → xác minh `/health/ready` và query → thu hồi mật khẩu cũ. Có thể dùng 2 user tạm để chuyển không downtime.

### Mật khẩu Redis

- Redis 7 hỗ trợ `ACL SETUSER`/`CONFIG SET requirepass`. Quy trình đơn giản có downtime ngắn: đặt `requirepass` mới trong config/compose (hoặc `CONFIG SET requirepass` + `CONFIG REWRITE`), cập nhật `REDIS_URL` ở app/worker, restart/redeploy, kiểm tra `PING` và `/health/ready`. Lưu ý BullMQ dùng cùng Redis nên worker cũng phải restart đồng bộ. Với Redis HA, xoay lần lượt từng node theo tài liệu nhà cung cấp.

### S3 / MinIO access key

- Tạo key mới (giữ key cũ hoạt động) → cập nhật `S3_ACCESS_KEY_ID`/`S3_SECRET_ACCESS_KEY` → redeploy API → kiểm tra upload/download thử → vô hiệu hóa/xóa key cũ. Đảm bảo bucket policy chỉ cho phép key mới.

### `METRICS_TOKEN`

- Tạo token mới ≥ 16 ký tự, cập nhật env app và cấu hình scrape (Prometheus `authorization.credentials`/secret) cùng lúc; kiểm tra `/metrics` trả 200 với token mới và 401 với token cũ/không token; sau đó bỏ token cũ.

### Secret CI/CD & deploy

- `STAGING_*`/`PROD_*` trong GitHub Environments: cập nhật secret → chạy lại workflow hoặc kiểm tra deploy smoke. Khóa SSH deploy: tạo keypair mới, thêm public key vào server (`authorized_keys`), cập nhật secret `*_DEPLOY_SSH_KEY`, deploy thử, xóa public key cũ.
- `RELEASE_TOKEN`/`GITHUB_TOKEN`: PAT có hạn — tạo PAT mới, cập nhật secret, thu hồi PAT cũ. GHCR package token dùng `GITHUB_TOKEN` ngắn hạn theo job.
- `SEED_*`: chỉ dùng local/seed demo; không chạy seed với mật khẩu mặc định ở production.

### Quy trình chung sau xoay secret

1. Xác minh `/health/ready` = 200, đăng nhập thử, gọi endpoint có xác thực, upload/download file thử (nếu xoay S3), scrape metrics thử.
2. Kiểm tra log không còn lỗi xác thực/kết nối tới secret cũ.
3. Thu hồi secret cũ ở mọi nơi (secret manager, GitHub, server, CI cache).
4. Ghi lại vào nhật ký thay đổi; nếu secret bị lộ, xử lý như sự cố bảo mật (mục 8) và đánh giá phạm vi ảnh hưởng.

## 8. Xử lý sự cố (incident handling)

### 8.1. Quy trình chung

1. **Phát hiện & xác nhận**: alert hoặc báo cáo người dùng → kiểm tra `/health/ready`, `/metrics`, log gần nhất, lịch sử deploy/commit gần đây.
2. **Phân loại mức độ**: SEV1 (mất dịch vụ/toàn bộ người dùng bị ảnh hưởng/bảo mật), SEV2 (suy giảm một phần), SEV3 (ảnh hưởng nhỏ/cục bộ).
3. **Giảm thiểu ngay** (rollback nếu do deploy, scale thêm, restart dịch vụ lỗi, tắt tính năng gây lỗi nếu có flag...). Ưu tiên khôi phục dịch vụ trước, điều tra gốc sau.
4. **Thông báo** cho stakeholder theo kênh đã định; cập nhật trạng thái đều đặn.
5. **Khắc phục gốc & xác minh**: smoke `/health`, `/health/ready`, luồng đăng nhập, endpoint chính, metrics trở lại bình thường.
6. **Postmortem** (blameless) trong vòng 1–3 ngày làm việc với timeline, nguyên nhân gốc, hành động khắc phục, đầu mục cải tiến có owner/deadline.

### 8.2. Playbook theo tình huống

| Tình huống | Dấu hiệu | Kiểm tra nhanh | Giảm thiểu |
| --- | --- | --- | --- |
| Deploy gây lỗi | 5xx tăng ngay sau deploy, log `request failed` | So sánh digest/thời điểm deploy, xem job summary CD | Rollback image digest trước đó (mục 9), kiểm tra migration |
| Postgres down/quá tải | `/health/ready` 503 `database: down`; log `health check: database is down`; lỗi Prisma P1001/P1017 | `pg_isready`, `SELECT 1`, số connection, CPU/disk/IO | Khôi phục DB/failover; giảm tải; kiểm tra connection leak/PgBouncer |
| Hết connection DB | Log `too many clients`/P1017, latency tăng | `SELECT count(*) FROM pg_stat_activity;` so với `max_connections` | Giảm instance/connection_limit, bật PgBouncer, kill query bất thường có chọn lọc |
| Redis down | `/health/ready` 503 `redis: down`; log cache/rate limit/idempotency/queue | `redis-cli PING`, memory, disk (AOF), log Redis | Khởi động lại/failover Redis; xem mục 4 (degradation, khôi phục) |
| 429 tăng đột biến | `http_requests_total{status_code="429"}` tăng, log `request rejected` `RATE_LIMITED` | Phân bố theo IP/user, endpoint; kiểm tra client retry storm/bot | Rate limit chặn abuse; điều chỉnh `RATE_LIMIT_*` có kiểm soát; chặn IP ở WAF/LB nếu cần |
| 5xx tăng cao | `/metrics` status 5xx, log error có `err`, `requestId` | Lọc log theo `requestId`, xem Prisma/S3/mail error | Rollback nếu do deploy; sửa dependency; thông báo nếu kéo dài |
| Readiness fail lẻ tẻ | Instance bị LB loại | Kiểm tra probe timeout, Redis/DB latency từ instance | Tăng timeout probe hợp lý, điều tra mạng/latency; kiểm tra `maxRetriesPerRequest` |
| Queue mail backlog/failed | `bull:mail:wait`/`failed` tăng, log `mail job failed` | `redis-cli` kiểm tra độ sâu, log worker, kết nối SMTP/Mailpit | Kiểm tra SMTP/credentials, tăng worker, requeue job failed sau khi sửa; job retry 3 lần backoff |
| Disk đầy | Container bị kill/không ghi được log/DB lỗi | `df -h`, `docker system df`, kích thước volume/log | Dọn log/container/image cũ an toàn, tăng volume, bật log rotation tập trung; kiểm tra backup chiếm chỗ |
| Latency cao | p99 tăng trên histogram | Phân bố route/status, DB chậm, Redis chậm, event loop lag/GC | Scale API/DB, tối ưu query/index, kiểm tra kết nối Redis/DB, rate limit endpoint nặng |
| Lộ secret | Cảnh báo gitleaks/scan hoặc báo cáo | Xác định secret bị lộ và phạm vi | Thu hồi/xoay ngay theo mục 7; rà log truy cập bất thường; audit refresh token; thông báo |
| Migration thất bại | Job `migrate-*` đỏ, deploy dừng | Log `prisma migrate deploy`, trạng thái `_prisma_migrations`, lỗi schema/data | Không deploy tiếp; sửa migration (nếu chưa apply) hoặc restore backup nếu đã apply dở; cân nhắc migration mới thay thế (forward-only) |
| Mail không tới (chỉ dev) | Không thấy mail trong Mailpit | Worker có chạy không? `bull:mail:*` có key không? | Chạy `pnpm dev:worker` hoặc service `worker`; kiểm tra Mailpit 8025 |

### 8.3. Cảnh báo metrics khuyến nghị

- `up{job="base-be"}` = 0 (không scrape được) trong 1–2 phút.
- Readiness thất bại: probe bên ngoài hoặc tỷ lệ 5xx trên `/health/ready`.
- Tỷ lệ `http_requests_total{status_code=~"5.."}` / tổng > ngưỡng (ví dụ 1–5% trong 5 phút).
- p99 `http_request_duration_seconds` vượt SLO (ví dụ 1s) trong 5–10 phút.
- `http_requests_total{status_code="429"}` tăng đột biến.
- Postgres/Redis: connection, latency, CPU, memory, disk, replication lag; BullMQ wait/failed; tỷ lệ lỗi nodemailer.
- Container restart count, OOMKilled, disk usage > 80%.

## 9. Rollback

### 9.1. Rollback ứng dụng (không có thay đổi DB phá vỡ tương thích)

- **Qua CI/CD**: chạy lại workflow `cd.yml` từ commit/tag tốt gần nhất (hoặc `workflow_dispatch` trên ref tốt), image sẽ được build/quét/promote/deploy theo đúng quy trình. Hoặc tạo tag/commit revert trên `main` để kích hoạt pipeline mới.
- **Thủ công trên deploy host** (template SSH): dùng digest/tag của phiên bản tốt trước đó (lấy từ job summary/CD logs/GHCR):

  ```bash
  docker pull ghcr.io/<owner>/<repo>@sha256:<digest-tot>
  docker rm -f base-be base-be-worker || true
  docker run -d --name base-be --restart unless-stopped --env-file /etc/base-be/prod.env -p 3000:3000 ghcr.io/<owner>/<repo>@sha256:<digest-tot>
  docker run -d --name base-be-worker --restart unless-stopped --env-file /etc/base-be/prod.env ghcr.io/<owner>/<repo>@sha256:<digest-tot> node dist/worker.js
  ```

- Xác minh sau rollback: `curl -fsS <BASE_URL>/health` và `/health/ready`; kiểm tra luồng đăng nhập và endpoint bị ảnh hưởng; theo dõi log/metrics 10–15 phút.
- Lưu ý worker cũ/mới dùng chung queue `mail`: job đã enqueue tương thích format `MailMessage` hiện tại; nếu thay đổi schema job giữa hai phiên bản, cần drain queue hoặc đảm bảo tương thích hai chiều.

### 9.2. Rollback dữ liệu / migration

- Migration được viết **forward-only**. Với thay đổi phá vỡ (rename/drop cột/bảng), ưu tiên deploy bản sửa (migration mới khôi phục cấu trúc/dữ liệu) thay vì sửa lịch sử migration.
- Nếu migration vừa apply làm hỏng dữ liệu và không thể sửa nhanh: dừng API/worker → restore từ backup trước deploy (mục 5.1) → deploy lại image tương ứng với backup → kiểm tra → mở traffic. Ghi nhận dữ liệu phát sinh giữa backup và thời điểm sự cố để đối chiếu/replay nếu cần.
- Không chạy `prisma migrate resolve --rolled-back` hoặc xóa bản ghi `_prisma_migrations` trừ khi đã xác định chính xác migration đó chưa/không thể apply và có kế hoạch rõ ràng.

### 9.3. Rollback cấu hình/secret

Nếu lỗi do thay đổi env/secret: khôi phục giá trị trước đó trong secret manager/file env → restart/redeploy; lưu ý xoay `JWT_ACCESS_SECRET` không thể "khôi phục token cũ" vì secret cũ chỉ dùng được nếu triển khai lại toàn bộ instance với secret cũ (không khuyến nghị nếu secret đã bị lộ).

## 10. Troubleshooting nhanh (local/dev)

| Triệu chứng | Nguyên nhân thường gặp | Cách xử lý |
| --- | --- | --- |
| `Invalid environment configuration` | Thiếu/sai `.env` (secret < 32 ký tự, `METRICS_TOKEN` < 16, S3 mặc định ở production...) | Đối chiếu `.env.example` và `src/config/env.ts`; copy lại `.env` |
| `pnpm test:integration`/`test:e2e` lỗi kết nối Docker | Docker daemon chưa chạy hoặc không có quyền | Khởi động Docker Desktop/daemon; chạy lại; xem `test/helpers/infra.ts` (image `postgres:16-alpine`, `redis:7-alpine`) |
| `PrismaClient did not initialize yet` | Chưa chạy `pnpm prisma:generate` | Chạy `pnpm prisma:generate` (các job CI đều chạy bước này) |
| `pnpm dev` hot reload chậm/không nhận trên Docker Windows | Bind mount không truyền inotify | Chạy `pnpm dev` trên host theo Cách A trong README |
| `docker compose up` lỗi cổng đã dùng | Postgres/Redis local đang chạy | Dừng service local hoặc đổi port mapping |
| `/metrics` trả 401 | `METRICS_TOKEN` được đặt nhưng gọi thiếu/sai Bearer | Gửi `Authorization: Bearer <METRICS_TOKEN>` hoặc bỏ trống token khi dev |
| Load test fail do 429 | Bucket auth mặc định chỉ 10/phút | Tăng `RATE_LIMIT_AUTH_MAX`/`RATE_LIMIT_MAX` cho môi trường test (xem LOAD_TEST.md) |
| Mail không hiện trong Mailpit | Worker không chạy hoặc chưa enqueue | Bật worker (`pnpm dev:worker` / service `worker`); kiểm tra Redis key `bull:mail:*` |
| Upload file 500 | Bucket chưa tồn tại hoặc MinIO chưa healthy | Kiểm tra service `minio-init` đã chạy thành công; bucket `base-be-files` tồn tại |
| MinIO unhealthy trong compose | Image không có `curl` hoặc khởi động chậm | Kiểm tra log `minio`; tăng `start_period`/kiểm tra healthcheck phù hợp phiên bản image |
| `Prisma migrate` lỗi vì prepared statements/PgBouncer | Migration chạy qua transaction pool | Dùng URL kết nối trực tiếp cho job migrate |
| Testcontainers pull image chậm/lỗi mạng | Mạng registry chậm hoặc rate limit | Thử lại; pull trước `docker pull postgres:16-alpine redis:7-alpine`; cấu hình mirror registry nếu có |
