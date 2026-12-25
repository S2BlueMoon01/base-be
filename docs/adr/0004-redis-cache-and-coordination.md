# ADR 0004 — Redis cho cache và điều phối

- **Trạng thái**: Accepted
- **Ngày**: 2026-12-25

## Bối cảnh

Ứng dụng cần: cache dữ liệu đọc nhiều (access snapshot quyền, chi tiết user), rate limit theo IP/user, idempotency key cho request ghi, distributed lock cho tác vụ có thể chạy trùng, và queue gửi mail bất đồng bộ. Các nhu cầu này đều cần thao tác atomic, độ trễ thấp, TTL, và phải định hướng **không biến Redis thành phụ thuộc cứng** khiến API ngừng hoạt động khi Redis sự cố.

## Quyết định

Dùng **Redis 7** (ioredis) cho cả 5 mục đích, gom sau `RedisService` + các service chuyên trách, với tiền tố key theo `CACHE_PREFIX` và **fail-open cho đường đọc/tiện ích**.

### Nguyên tắc chung

- `RedisService`: `lazyConnect`, `enableOfflineQueue: false`, `maxRetriesPerRequest: 2`; lỗi kết nối khi khởi động chỉ log cảnh báo (app vẫn lên); đóng gọn khi shutdown.
- Key luôn có prefix (`<CACHE_PREFIX>:...`); `delByPrefix` dùng `SCAN` + escape glob, không dùng `KEYS`.
- Mỗi thành phần chịu lỗi Redis độc lập: cache/lock/rate limit/idempotency/queue tự bắt lỗi tại boundary, log cảnh báo và áp dụng hành vi mặc định an toàn; readiness phản ánh Redis `down` để LB giảm tải.

### Cache (`CacheService`, `AccessControlService`)

- Cache-aside `getOrSet`; key `perm:user:<userId>` TTL `PERMISSIONS_CACHE_TTL_SEC` (60s), `users:detail:<id>` TTL `CACHE_TTL_SEC` (60s) — có thể cấu hình qua env.
- Invalidation tường minh: PATCH user đổi role/status hoặc DELETE user → `invalidateUser` + xóa `users:detail:<id>`; PATCH role → `invalidateRoleHolders(roleId)`; helper `invalidateAll` có sẵn khi cần xóa theo prefix.
- Lỗi Redis → cache miss (đọc DB), không làm lỗi request; `x-cache: HIT|MISS` trên endpoint chi tiết user.

### Rate limit (`RateLimitGuard`, `RateLimitService`)

- Fixed-window bằng Lua atomic (`INCR` + `PEXPIRE` trong một script), 2 bucket: `auth` cho `/api/v1/auth/*` (`RATE_LIMIT_AUTH_MAX`/`RATE_LIMIT_AUTH_WINDOW_SEC`) và mặc định (`RATE_LIMIT_MAX`/`RATE_LIMIT_WINDOW_SEC`).
- Định danh `request.user?.id ?? request.ip` (với `TRUST_PROXY` đúng khi sau LB); trả header `X-RateLimit-Limit/Remaining/Reset`; vượt ngưỡng → `429` + `Retry-After`.
- Redis lỗi → **fail-open** (cho request), log warn `rate limit check failed; allowing request`. Đánh đổi có chủ đích: bảo toàn sẵn sàng; readiness cảnh báo để xử lý.

### Idempotency (`IdempotencyInterceptor`, `IdempotencyService`)

- Áp dụng cho POST/PUT/PATCH/DELETE có header `idempotency-key` (≤ 255 ký tự). Scope `${method} ${route}:${actor}`, key Redis `<prefix>:idem:<sha256(scope:key)>`, fingerprint body.
- Begin bằng Lua: `acquired` (lưu in-progress + token), `replay` (trả body đã lưu + header `idempotency-replayed: true`), `pass` (không có key).
- Hoàn tất lưu body envelope kèm token check; lỗi giữa chừng → abort xóa key để client retry được. Cùng key khác payload → `409 IDEMPOTENCY_KEY_REUSED`; đang xử lý → `409 IDEMPOTENCY_IN_PROGRESS`.
- Redis lỗi → `pass` (xử lý như không có key, **mất bảo vệ replay**), log warn; readiness báo Redis down.

### Lock (`LockService`)

- `SET key token NX PX ttl` với token random; gia hạn/nhả bằng Lua kiểm tra token (không nhả nhầm lock của người khác); `withLock` ném `409 LOCK_NOT_ACQUIRED`.
- Redis lỗi → `acquire` trả `null` (không chạy tác vụ cần lock) thay vì chạy trùng.

### Queue (`QueueService`, `MailProcessor`)

- **BullMQ** trên cùng Redis: queue `mail`, job `send-mail`, attempts 3, backoff exponential 1000ms, giữ 100 completed / 500 failed; worker riêng (`src/worker.ts`) concurrency 5.
- Enqueue lỗi → log error, nghiệp vụ chính (tạo user) vẫn thành công (mail có thể không gửi); worker đóng gọn khi SIGTERM/SIGINT.
- Vì job mail đã chờ nằm trong Redis, bật AOF (`appendonly yes`, `appendfsync everysec`) để giảm mất job khi Redis restart.

## Hệ quả

- **Tích cực**: một phụ thuộc vận hành đơn giản cho nhiều nhu cầu; Lua đảm bảo atomic cho rate limit/idempotency/lock; Redis lỗi không làm API ngừng hoàn toàn (DB vẫn là nguồn sự thật); rate limit chặt hơn cho auth; idempotency chống ghi trùng; mail gửi bất đồng bộ, retry được.
- **Tiêu cực**: fail-open nghĩa là khi Redis chết tạm mất rate limit, idempotency và có thể mất mail mới nếu enqueue lỗi — cần cảnh báo readiness/alert (RUNBOOK mục 4, 8.3); fixed-window có thể cho burst gấp đôi tại biên cửa sổ (chấp nhận được); `invalidateAll` chưa dùng ngoài test (knip cho phép vì là method public); refresh token/audit vẫn ghi Postgres nên không phụ thuộc Redis.
- **Vận hành**: xem RUNBOOK mục 4 (suy giảm Redis), mục 5.2 (backup/AOF), mục 6 (HA/scale, tách queue khi cần).

## Phương án thay thế

- **Rate limit trong bộ nhớ (memory)**: không chia sẻ giữa các replica, mất khi restart, không phù hợp scale ngang.
- **Idempotency/lock bằng DB**: bền hơn nhưng tăng tải/khóa DB cho request thường xuyên và phức tạp hơn; Redis phù hợp TTL ngắn.
- **Redis Cluster/Sentinel ngay từ đầu**: tăng độ phức tạp vận hành cho base project; kiến trúc hiện tương thích khi chuyển sang managed Redis HA sau.
- **RabbitMQ/Kafka cho queue**: mạnh hơn về durability/routing nhưng thêm một hệ thống phải vận hành; BullMQ đủ cho nhu cầu hiện tại và tận dụng Redis sẵn có.
- **Không cache (chỉ DB)**: đơn giản nhưng mỗi request auth phải truy vấn DB nhiều bảng → tăng latency/tải DB.
