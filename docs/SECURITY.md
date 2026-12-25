# Bảo mật — base-be

Tài liệu này mô tả các biện pháp bảo mật đang có trong mã nguồn, ánh xạ theo **OWASP Top 10 (2021)**, cùng các giới hạn cần biết khi triển khai production.

## 1. Quản lý secret & cấu hình

- Toàn bộ biến môi trường được validate bằng zod tại `src/config/env.ts`; thiếu/sai cấu hình → ứng dụng không khởi động (fail-fast).
- `JWT_ACCESS_SECRET` bắt buộc ≥ 32 ký tự; `CURSOR_SECRET` nếu cấp ≥ 16 ký tự, nếu không sẽ dẫn xuất bằng SHA-256 từ `JWT_ACCESS_SECRET` + hậu tố.
- `NODE_ENV=production` từ chối chạy nếu `S3_ACCESS_KEY_ID` hoặc `S3_SECRET_ACCESS_KEY` vẫn là giá trị mặc định `minioadmin`.
- `.env` không được commit (`.gitignore`), chỉ commit `.env.example` với giá trị dev. `gitleaks` chạy trong CI với `.gitleaks.toml`; các allowlist chỉ áp dụng cho fixtures test/docs và `.env.example`.
- Khi triển khai: cấp secret qua GitHub Environments/Secrets cho CI/CD và secret manager (Vault, AWS Secrets Manager, K8s Secret...) cho runtime; không đưa secret vào image, Dockerfile, compose production hay log.
- `METRICS_TOKEN` (nếu đặt) bảo vệ `/metrics` bằng so sánh timing-safe.

## 2. OWASP Top 10 (2021) — checklist ánh xạ

### A01: Broken Access Control

- **Auth mặc định toàn cục**: `AuthGuard` là `APP_GUARD` đầu tiên; mọi route yêu cầu Bearer token trừ khi gắn `@Public()`. Route public: `/auth/login`, `/auth/refresh`, `/auth/logout`, `/health*`, `/metrics`, `/docs*` (theo cấu hình).
- **RBAC theo permission**: `PermissionsGuard` kiểm tra `@RequirePermissions` với access snapshot lấy từ DB/Redis; role mặc định `user` chỉ có `files:*`, `admin` có toàn bộ.
- **Hiệu lực ngay của thay đổi quyền**: access snapshot cache bị xóa khi cập nhật user/role; user bị vô hiệu hóa bị chặn ngay ở `AuthGuard` (`403 ACCOUNT_DISABLED`) dù access token còn hạn; user đã xóa mềm bị từ chối (`401 INVALID_TOKEN`).
- **Sở hữu dữ liệu**: `FilesService` luôn lọc theo `ownerId` của user hiện tại cho list/download/delete; không có endpoint truy cập file của người khác.
- **Chống tự xóa**: `DELETE /users/:id` với chính mình trả `409 CANNOT_DELETE_SELF`; role hệ thống được bảo vệ (`409 SYSTEM_ROLE_PROTECTED`).
- **Soft delete & thu hồi phiên**: xóa user đặt `deletedAt`, `DISABLED` và thu hồi toàn bộ refresh token trong cùng transaction.
- **Rủi ro còn lại**: `/docs` và `/docs-json` bật mặc định cho tiện dev — production nên đặt `SWAGGER_ENABLED=false` hoặc chặn ở gateway. `/health` tiết lộ version/uptime — chấp nhận được cho hạ tầng nội bộ, có thể giới hạn qua network policy.

### A02: Cryptographic Failures

- Mật khẩu băm bằng **scrypt** (`N=16384, r=8, p=1`, key length 64, salt 16 byte ngẫu nhiên, lưu dạng `scrypt$N$r$p$salt$hash`), so sánh bằng `timingSafeEqual`; không lưu plaintext.
- **Refresh token** là chuỗi ngẫu nhiên 256-bit, chỉ lưu SHA-256 hash trong DB; plaintext chỉ trả một lần cho client.
- **Access token** ký HS256 với secret ≥ 32 ký tự, kiểm tra chữ ký, hạn, `iss`, `aud`, `typ`; TTL ngắn (mặc định 15 phút).
- **Pagination cursor** ký HMAC-SHA256 bằng `CURSOR_SECRET`, escape glob khi `SCAN`/`DEL`.
- **So sánh token** (`METRICS_TOKEN`) dùng `timingSafeEqual`.
- **TLS**: production phải kết thúc TLS ở LB/reverse proxy (hoặc chạy sau ingress có TLS); Redis dùng `rediss://` nếu đi qua mạng không tin cậy; mail SMTP dùng STARTTLS hoặc implicit TLS (`MAIL_SECURE=true`); S3 dùng HTTPS endpoint.
- **Giới hạn**: chưa có envelope encryption cho dữ liệu nhạy cảm trong DB hay key rotation tự động; secrets cần được quản lý/xoay qua quy trình trong RUNBOOK.

### A03: Injection

- **SQL Injection**: mọi truy vấn dùng Prisma (parameterized); không có raw SQL ghép chuỗi; Lua script chỉ nhận key và tham số số/JSON do ứng dụng kiểm soát.
- **XSS**: API trả JSON, không render HTML từ input người dùng; mail template escape HTML nếu chèn dữ liệu (helper `escapeHtml`); Fastify mặc định `application/json`; helmet đặt CSP và security headers. Swagger UI cần inline script/style nên CSP cho phép `'unsafe-inline'` cho script/style — chỉ ảnh hưởng trang docs, nên tắt ở production.
- **Command injection / path traversal**: không gọi shell; tên file upload được `sanitizeFilename` (bỏ path separator, control char, ký tự lạ, không bắt đầu bằng dấu chấm, tối đa 200 ký tự) và object key luôn có tiền tố `files/<ownerId>/<uuid>-`.
- **NoSQL/Redis injection**: key Redis được ghép từ prefix cố định + định danh đã kiểm soát; rate limit/idempotency dùng Lua với `KEYS[1]`, `ARGV` do code tạo.
- **Validation**: toàn bộ body/query/param đi qua zod DTO + `ZodValidationPipe`; object schema mặc định loại bỏ key không khai báo (giảm rủi ro mass assignment). Giới hạn độ dài chuỗi (email, displayName ≤ 100, password 8–128, idempotency key ≤ 255), giới hạn `limit` phân trang ≤ 100, upload ≤ `MAX_UPLOAD_BYTES` và tối đa 1 file/request.
- **Rủi ro còn lại**: upload không kiểm tra magic byte/MIME allowlist — nếu phục vụ file công khai cần thêm kiểm duyệt nội dung, antivirus hoặc chỉ cho tải qua presigned URL ngắn hạn như hiện tại (bucket private).

### A04: Insecure Design

- Auth dùng refresh token rotation theo family + reuse detection (thu hồi cả family, ghi audit `auth.refresh_reuse`).
- Rate limiting hai bucket (auth chặt hơn mặc định), fixed-window Redis Lua, header `X-RateLimit-*`, `429` + `Retry-After`.
- Idempotency key chống xử lý trùng cho request ghi, phát hiện tái sử dụng key với payload khác (`409`).
- Soft delete, audit log cho hành động nhạy cảm, phân trang cursor/offset có giới hạn.
- Error 500 không lộ stack/message nội bộ; 4xx có mã lỗi ổn định.
- Fail-open cho rate limit/idempotency/cache khi Redis lỗi là đánh đổi có chủ đích để bảo toàn tính sẵn sàng; readiness sẽ báo `redis: down` để LB ngừng route request (xem RUNBOOK).

### A05: Security Misconfiguration

- Helmet bật mặc định với CSP tường minh (`default-src 'self'`, ảnh `data:`, script/style `'self' 'unsafe-inline'` cho Swagger).
- CORS theo allowlist `CORS_ORIGINS` (không dùng `*`), chỉ expose các header cần thiết (`x-request-id`, `x-cache`, `x-ratelimit-*`, `idempotency-replayed`), cho phép header `content-type`, `authorization`, `x-request-id`, `idempotency-key`.
- Request ID được kiểm tra regex `^[A-Za-z0-9._:-]{1,128}$` trước khi chấp nhận từ client (chống header injection/log forging); ngược lại sinh UUID.
- Docker runtime: image Alpine tối giản, multi-stage chỉ copy `node_modules` production (đã `prune --prod`), `dist`, `package.json`; chạy user `node` (non-root); entrypoint `dumb-init`; `HEALTHCHECK`; OCI labels. Compose dev giới hạn log xoay vòng `10m × 3`; Redis yêu cầu mật khẩu; MinIO bucket private (`mc anonymous set none`).
- `.dockerignore` loại trừ `.git`, `.env*`, test, docs, CI khỏi build context.
- `TRUST_PROXY` mặc định `false`; chỉ bật khi thực sự sau proxy tin cậy để tránh giả mạo IP trong rate limit/audit.
- `SWAGGER_ENABLED` nên `false` ở production; `METRICS_TOKEN` nên đặt khi `/metrics` không được cô lập ở tầng mạng.
- CI bật CodeQL (`security-extended`), Trivy fs/image, gitleaks, `pnpm audit --audit-level=high`.

### A06: Vulnerable and Outdated Components

- Dependabot theo dõi npm, GitHub Actions, Docker hàng tuần (`.github/dependabot.yml`), gộp minor/patch để giảm nhiễu.
- CI: `pnpm audit --audit-level=high`, Trivy filesystem scan (vuln/secret/misconfig, CRITICAL/HIGH, bỏ qua unfixed) và Trivy image scan gate trước khi promote digest trong CD.
- Dependency ghim phiên bản chính xác trong `package.json`, lockfile `pnpm-lock.yaml` được commit, CI cài `--frozen-lockfile`.
- CodeQL quét `javascript-typescript` cho PR, push `main` và theo lịch.

### A07: Identification and Authentication Failures

- Chống brute force: rate limit bucket `auth` theo IP/user; thông báo lỗi đăng nhập thống nhất `INVALID_CREDENTIALS` cho cả email không tồn tại và sai mật khẩu (giảm user enumeration).
- Đổi mật khẩu qua PATCH user chỉ được phép với người có `users:write`; không có endpoint công khai tự đổi mật khẩu.
- Refresh token reuse detection thu hồi toàn bộ family; `logout-all` cho phép người dùng thu hồi mọi phiên.
- Tài khoản bị vô hiệu hóa không thể đăng nhập, refresh hay dùng access token cũ.
- **Giới hạn**: khi email không tồn tại, `AuthService.login` trả lỗi sớm mà không chạy scrypt giả, nên có thể có khác biệt thời gian nhỏ giữa email tồn tại và không tồn tại — nếu cần chống timing enumeration chặt hơn, bổ sung dummy hash verify. Chưa có 2FA/MFA, chưa có khóa tài khoản tạm thời sau nhiều lần sai (rate limit là lớp chính), chưa có OAuth/SSO — xem mục định hướng mở rộng trong ARCHITECTURE.

### A08: Software and Data Integrity Failures

- CI/CD xác minh source (`lint`, `typecheck`, `test:cov`), build image đa kiến trúc và **push theo digest**, quét Trivy trên đúng digest đó trước khi promote tag; deploy dùng digest bất biến nên nội dung image đã quét chính là nội dung chạy.
- Promotion chỉ thực hiện bằng `docker buildx imagetools create` từ digest đã quét (không rebuild).
- Migration chạy trong job riêng trước deploy; migration forward-only có version trong repo.
- Semantic-release chỉ tạo tag/CHANGELOG từ commit trên `main` sau khi verify/promote pass; commit message được kiểm tra commitlint và hook pre-push chạy typecheck + unit test.
- Webhook/outbox: chưa có xử lý sự kiện bên ngoài; khi bổ sung cần xác thực chữ ký nguồn gửi.

### A09: Security Logging and Monitoring Failures

- Log JSON qua pino có `requestId` (và `userId`), mọi response trả `x-request-id` để đối chiếu client ↔ server; audit log lưu `requestId`, IP, userAgent.
- Redact ở hai lớp: pino `redact` cho các key nhạy cảm và `redactSensitive` khi ghi metadata audit (đệ quy object/array, giới hạn độ sâu).
- Audit các sự kiện: đăng nhập, logout-all, phát hiện refresh token reuse, CRUD user/role, upload/delete file.
- Metrics Prometheus + `/health/ready` phục vụ cảnh báo (tỷ lệ 5xx, latency, 429, readiness); khuyến nghị cảnh báo chi tiết trong RUNBOOK.
- **Giới hạn**: chưa có tích hợp SIEM/centralized logging sẵn — production nên đẩy log stdout sang hệ thống tập trung (xem RUNBOOK).

### A10: Server-Side Request Forgery (SSRF)

- API không nhận URL từ người dùng để fetch; S3 endpoint/region cấu hình từ env tin cậy, presigned URL tạo phía server cho object key do server sinh.
- Nodemailer/S3 client chỉ kết nối tới endpoint cấu hình; không có webhook gọi ra ngoài.
- Khi mở rộng (avatar từ URL, import file từ URL...), bắt buộc allowlist domain/IP và chặn metadata endpoint.

## 3. Checklist bảo mật triển khai (production)

- [ ] Đổi toàn bộ secret mặc định: `JWT_ACCESS_SECRET`, `CURSOR_SECRET` (hoặc để dẫn xuất từ secret mạnh), mật khẩu DB/Redis, S3 access key/secret, `METRICS_TOKEN`, `SEED_*` (không chạy seed demo ở production).
- [ ] `NODE_ENV=production`, `SWAGGER_ENABLED=false` (hoặc bảo vệ docs bằng auth/gateway), `LOG_PRETTY=false`, `LOG_LEVEL=info`, `TRUST_PROXY=true` khi sau LB.
- [ ] CORS chỉ gồm domain thật của frontend; dùng HTTPS end-to-end tới LB; Redis qua TLS nếu khác mạng.
- [ ] `/metrics` bảo vệ bằng token hoặc chỉ cho mạng nội bộ scrape; `/health/ready` chỉ cho LB/nội bộ nếu cần.
- [ ] Chạy container non-root (image đã cấu hình user `node`), cân nhắc `--read-only` với tmpfs, giới hạn CPU/memory, log driver tập trung.
- [ ] Bật backup Postgres + Redis + MinIO, thử khôi phục định kỳ (RUNBOOK).
- [ ] Bật Dependabot alerts, secret scanning/push protection, branch protection trên `main`.
- [ ] Đặt review bắt buộc cho environment `production`; giới hạn quyền ghi GHCR và secret deploy theo environment.
- [ ] Cấu hình cảnh báo: tỷ lệ 5xx, latency p99, 429 tăng đột biến, readiness fail, dung lượng đĩa/DB/Redis, job mail failed.

## 4. Báo cáo lỗ hổng

Vui lòng báo cáo riêng cho maintainer (không mở issue công khai chứa chi tiết khai thác), kèm phiên bản/commit, mô tả, bước tái hiện và đánh giá ảnh hưởng. Không kiểm thử tấn công trên hệ thống production hoặc dữ liệu của người khác khi chưa được cho phép.
