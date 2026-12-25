# Load test — base-be

Mục tiêu: đo throughput và độ trễ các endpoint chính, phát hiện hồi quy hiệu năng trước khi lên staging/production, đồng thời hiểu rõ tác động của rate limit và các dependency (Postgres, Redis, S3).

Script: [`scripts/load-test.mjs`](../scripts/load-test.mjs) dùng [autocannon](https://github.com/cloudflare/autocannon), chạy tuần tự từng scenario, in mỗi scenario một dòng JSON tổng kết và thoát mã lỗi nếu có response non-2xx, lỗi mạng hoặc timeout.

## 1. Chuẩn bị môi trường

- Chạy mục tiêu trên môi trường **staging hoặc local** đã seed dữ liệu, **không chạy lên production**.
- Có sẵn tài khoản để test endpoint cần xác thực (mặc định: `admin@example.com` / `Admin@123456` sau khi seed).
- Với endpoint cần auth/RBAC, cần dữ liệu thật trong DB (user, role...) đúng như kịch bản.

### Cấu hình rate limit cho load test

Rate limit mặc định khá chặt cho mục đích đo tải:

- `RATE_LIMIT_MAX=100`, `RATE_LIMIT_WINDOW_SEC=60` cho bucket mặc định.
- `RATE_LIMIT_AUTH_MAX=10`, `RATE_LIMIT_AUTH_WINDOW_SEC=60` cho bucket `auth` (`/api/v1/auth/*`).

Script đếm response `429` là `non2xx` (thất bại). Vì vậy khi load test, chạy app với ngưỡng cao hơn (chỉ trên môi trường test), ví dụ:

```bash
RATE_LIMIT_MAX=100000 RATE_LIMIT_AUTH_MAX=100000 RATE_LIMIT_WINDOW_SEC=60 RATE_LIMIT_AUTH_WINDOW_SEC=60 pnpm dev
```

Hoặc chạy CD với biến môi trường tương tự trên môi trường staging chuyên cho benchmark. Sau khi test, khôi phục ngưỡng bình thường.

Nếu muốn kiểm chứng hành vi rate limit thay vì đo throughput, hãy giữ ngưỡng thấp và chấp nhận thấy `429` — khi đó script sẽ cố ý thoát mã 1 kèm gợi ý tăng `RATE_LIMIT_*`.

## 2. Biến môi trường của script

| Biến | Mặc định | Mô tả |
| --- | --- | --- |
| `LOAD_BASE_URL` | `http://localhost:3000` | Base URL của API (bỏ dấu `/` cuối). |
| `LOAD_DURATION_SEC` | `15` | Thời gian chạy mỗi scenario (giây, > 0). |
| `LOAD_CONNECTIONS` | `20` | Số connection đồng thời (autocannon). |
| `LOAD_EMAIL` | _(trống)_ | Email dùng để lấy token và chạy scenario auth/users. |
| `LOAD_PASSWORD` | _(trống)_ | Mật khẩu tương ứng. |

Nếu cung cấp `LOAD_EMAIL`/`LOAD_PASSWORD`, script:

1. Gọi `POST /api/v1/auth/login` một lần để lấy `accessToken` (lỗi nếu login thất bại hoặc response không có token).
2. Thêm scenario `auth:login` (POST login) và `users:list` (GET `/api/v1/users` với Bearer token).

Nếu không cung cấp, script chỉ chạy scenario `health`.

## 3. Scenarios

| Scenario | Request | Ghi chú |
| --- | --- | --- |
| `health` | `GET /health` | Không chạm DB/Redis, không rate limit — đo baseline overhead của HTTP stack/Fastify. |
| `auth:login` | `POST /api/v1/auth/login` | Chạm Postgres (tìm user, verify scrypt) + Redis (rate limit) + ghi refresh token + audit. Đây là scenario nặng nhất; với mặc định `LOAD_CONNECTIONS=20` có thể tốn CPU do scrypt. |
| `users:list` | `GET /api/v1/users` | Yêu cầu token admin (`users:read`); chạm AuthGuard (access snapshot Redis), rate limit Redis, query Postgres cursor pagination. |

## 4. Cách chạy

```bash
# 1) Môi trường local: bật dịch vụ + seed + chạy app với rate limit cao
cp .env.example .env
docker compose up -d postgres redis mailpit minio minio-init
pnpm prisma:generate && pnpm prisma:migrate && pnpm prisma:seed
RATE_LIMIT_MAX=100000 RATE_LIMIT_AUTH_MAX=100000 pnpm dev

# 2) Terminal khác: chạy load test mặc định (chỉ health)
pnpm test:load

# 3) Chạy đầy đủ 3 scenario với tài khoản seed
LOAD_BASE_URL=http://localhost:3000 \
LOAD_DURATION_SEC=30 \
LOAD_CONNECTIONS=50 \
LOAD_EMAIL=admin@example.com \
LOAD_PASSWORD='Admin@123456' \
pnpm test:load
```

Lưu ý shell: mật khẩu có ký tự đặc biệt (`!`, `$`...) cần đặt trong nháy đơn. Trên PowerShell dùng `$env:LOAD_EMAIL='admin@example.com'` trước khi chạy.

### Chạy từng phần nhỏ (khuyến nghị khi mới bắt đầu)

- Bước 1 — smoke: `LOAD_DURATION_SEC=5 LOAD_CONNECTIONS=5 pnpm test:load` (health).
- Bước 2 — đọc có auth: tăng dần connection `10 → 25 → 50`, duration `15–30s`.
- Bước 3 — login: chạy riêng bằng cách chỉ đặt `LOAD_EMAIL`/`LOAD_PASSWORD` và bắt đầu với `LOAD_CONNECTIONS=5` (scrypt CPU-bound; xem log CPU của app/Postgres).
- Luôn ghi lại cấu hình máy chạy app/DB/Redis và phiên bản commit/image digest để so sánh giữa các lần.

## 5. Đọc kết quả

Mỗi scenario in một dòng JSON:

```json
{"scenario":"health","requestsPerSec":12345,"latencyP99Ms":4,"non2xx":0,"errors":0,"timeouts":0}
```

- `requestsPerSec`: throughput trung bình (requests/giây).
- `latencyP99Ms`: p99 latency (ms) của autocannon.
- `non2xx`, `errors`, `timeouts`: phải bằng `0` để lần chạy được coi là pass; bất kỳ giá trị > 0 nào làm script thoát mã 1.
- Script không in p50/p95/mean; nếu cần biểu đồ đầy đủ, chạy autocannon trực tiếp hoặc xuất thêm từ kết quả. Mục tiêu SLO gợi ý (cần hiệu chỉnh theo hạ tầng): `health` p99 < 50ms; `users:list` p99 < 300ms ở tải dự kiến; không có 5xx.

### Đối chiếu với observability

Trong lúc chạy, theo dõi:

- `/metrics`: `http_requests_total{status_code}`, histogram `http_request_duration_seconds`, `process_resident_memory_bytes`, event loop lag/CPU.
- Log app: lỗi `request failed` (5xx), cảnh báo Redis (`rate limit check failed`, cache/queue error), log Prisma chậm (nếu có).
- Postgres: `pg_stat_activity`, CPU, kết nối active/idle, slow query; Redis: `INFO stats`, `SLOWLOG`, memory.
- Nếu bật profile observability: `docker compose --profile observability up -d` để xem Prometheus/Grafana.

## 6. Phân tích nút cổ chai thường gặp

| Dấu hiệu | Hướng điều tra |
| --- | --- |
| p99 tăng theo connection, CPU app cao | Nút cổ chai CPU Node/scrypt/JSON; giảm connection hoặc tăng replica app; chú ý `auth:login` (scrypt N=16384). |
| Postgres CPU/IO cao, nhiều connection | Kiểm tra index/query plan, số connection (đặt `connection_limit`, dùng PgBouncer), thêm index cho `email`, `deleted_at`/`created_at`/`id` theo query thực tế. |
| Latency Redis cao, log cảnh báo cache/rate limit | Redis nghẽn/mạng; kiểm tra `SLOWLOG`, bộ nhớ, tách queue/cache. |
| Nhiều 429 | Đang giữ rate limit thấp; tăng `RATE_LIMIT_*` cho môi trường test hoặc giảm tải. |
| `timeouts` > 0 | Autocannon timeout mặc định 10s — có request kẹt (DB lock, pool cạn, SMTP...); xem log `request failed`/`request completed` với `durationMs` lớn. |
| Khác biệt lớn giữa `health` và `users:list` | Overhead nằm ở auth snapshot/rate limit/DB; kiểm tra cache hit access snapshot (Redis) và query list. |

## 7. Quy trình regression hằng kỳ (gợi ý)

1. Chạy trên cùng hạ tầng staging, cùng bộ dữ liệu seed chuẩn, cùng `LOAD_CONNECTIONS`/`LOAD_DURATION_SEC`.
2. Lưu output JSON mỗi lần chạy kèm commit SHA/image digest và cấu hình resource.
3. So sánh `requestsPerSec`, `latencyP99Ms`, `non2xx` giữa các lần; chặn merge/release nếu hồi quy nghiêm trọng (ví dụ throughput giảm > 20% hoặc p99 tăng gấp đôi so với baseline) — có thể tự động hóa bằng job CI thủ công (workflow_dispatch) sau này.

## 8. Ghi chú an toàn

- Chỉ chạy trên môi trường test/controlled. `auth:login` tạo refresh token và audit log thật trong DB đích — dùng DB staging riêng và dọn dữ liệu sau khi test nếu cần.
- Không đưa thông tin đăng nhập thật vào biến môi trường trên shell history dùng chung; dùng tài khoản test chuyên dụng.
- Tôn trọng giới hạn tài nguyên và chính sách của nhà cung cấp hạ tầng; không chạy load test nhắm vào hệ thống không do bạn kiểm soát.
