# ADR 0006 — API envelope, error model, idempotency & rate limit

- **Trạng thái**: Accepted
- **Ngày**: 2026-12-25

## Bối cảnh

Base backend được nhiều client dùng (frontend `base FE`, mobile, tích hợp bên thứ ba). Cần hợp đồng API nhất quán, dễ parse lỗi và hỗ trợ debug theo request, đồng thời bảo vệ API trước lạm dụng (brute force, retry storm) và xử lý trùng lặp khi client retry request ghi. Các yêu cầu này nên được giải quyết một lần ở tầng nền tảng thay vì lặp lại trong từng controller.

## Quyết định

### 1. Versioning & định dạng

- Prefix `/api/v1` cho toàn bộ API nghiệp vụ; endpoint hạ tầng (`/health`, `/health/ready`, `/metrics`, `/docs`, `/docs-json`) nằm ngoài prefix.
- JSON làm định dạng chính; response thành công bọc envelope `{ "data": ... }` (kèm `meta` khi phân trang); endpoint `204` trả body rỗng. Envelope được áp dụng bởi `ResponseEnvelopeInterceptor` toàn cục; các endpoint hạ tầng dùng `@Res()` trả raw (Prometheus text, health JSON) và được bỏ qua khỏi envelope.
- Phân trang: offset (`page`, `limit` mặc định 20, tối đa 100, meta `page/limit/total/totalPages/hasNextPage/hasPreviousPage`) và cursor (HMAC-SHA256 ký bằng `CURSOR_SECRET`, base64url; cursor lỗi/chữ ký sai → `400 INVALID_CURSOR`). `buildPageMeta` dùng chung.

### 2. Error model

- Mọi lỗi đi qua `AllExceptionsFilter` + `error-mapper.ts`, trả `{ "error": { "code", "message", "details"?, "requestId" } }` với HTTP status phù hợp.
- Thứ tự map: `AppError` (service ném với `ERROR_CODES` ổn định) → `ZodValidationException` (`400 VALIDATION_ERROR` + details) → `HttpException` khác → lỗi Fastify (`413`, `415`, `400`) → lỗi Prisma (`P2002` unique → `409 CONFLICT`, `P2025` không tìm thấy → `404 NOT_FOUND`, `P2003` khóa ngoại → `409 CONFLICT`) → lỗi zod thô → fallback `500 INTERNAL_ERROR` (không lộ chi tiết nội bộ; log error kèm stack).
- Log theo mức: 4xx → warn (`request rejected`), 5xx → error (`request failed`), luôn kèm `requestId`.
- `requestId`: lấy từ header `x-request-id` nếu khớp regex `^[A-Za-z0-9._:-]{1,128}$` (chống header injection/log forging), ngược lại sinh UUID; trả lại trong response header `x-request-id`, lưu trong AsyncLocalStorage để logger/audit dùng và ghi vào `audit_logs.request_id`.

### 3. Rate limiting hai bucket

- `RateLimitGuard` toàn cục (trừ endpoint có `@SkipRateLimit` như health/metrics), dùng Lua fixed-window trên Redis để atomic.
- Bucket `auth` cho path `/api/v1/auth/*` với ngưỡng chặt (`RATE_LIMIT_AUTH_MAX` mặc định 10, `RATE_LIMIT_AUTH_WINDOW_SEC` 60); bucket mặc định (`RATE_LIMIT_MAX` 100, `RATE_LIMIT_WINDOW_SEC` 60).
- Định danh theo `request.user?.id ?? request.ip`; trả `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`; vượt ngưỡng → `429 RATE_LIMITED` kèm `Retry-After`.
- Redis lỗi → fail-open (log warn); readiness báo `redis: down` (xem ADR 0004).

### 4. Idempotency cho request ghi

- `IdempotencyInterceptor` toàn cục áp dụng cho POST/PUT/PATCH/DELETE có header `Idempotency-Key` (tối đa 255 ký tự); không có key → xử lý bình thường.
- Scope `${method} ${route}:${actor}`; Redis key `<prefix>:idem:<sha256(scope:key)>`; fingerprint body để phát hiện tái sử dụng key với payload khác (`409 IDEMPOTENCY_KEY_REUSED`).
- Begin (Lua/SET NX): `acquired` → xử lý và lưu envelope hoàn chỉnh; `replay` → trả lại đúng body cũ + header `idempotency-replayed: true`; request đồng thời cùng key → `409 IDEMPOTENCY_IN_PROGRESS`; lỗi giữa chừng → abort xóa key để retry được.
- Redis lỗi → bỏ qua bảo vệ idempotency (`pass`), xử lý bình thường, log warn.

### 5. Validation & tiện ích request

- `ZodValidationPipe` toàn cục cho body/query/param; object schema loại bỏ key không khai báo (giảm mass assignment); giới hạn độ dài/giới hạn upload.
- CORS allowlist (`CORS_ORIGINS`, expose các header `x-request-id`, `x-cache`, `x-ratelimit-*`, `idempotency-replayed`), helmet CSP tường minh, `bodyLimit` = `MAX_UPLOAD_BYTES`.

## Hệ quả

- **Tích cực**: client parse response/lỗi thống nhất; mã lỗi ổn định (`ERROR_CODES`) tách khỏi message hiển thị; debug nhanh nhờ `requestId` xuyên log ↔ audit ↔ client; rate limit bảo vệ auth tốt hơn bucket chung; idempotency bảo vệ request ghi khi client retry mà không cần thay đổi service; cross-cutting tách khỏi controller nên dễ test.
- **Tiêu cực**: client phải bọc/giải nén envelope (trừ endpoint raw); idempotency chỉ đảm bảo khi Redis khỏe (fail-open); rate limit fixed-window có biên burst; endpoint `204` không có envelope nên tài liệu client cần lưu ý; envelope cho file download/presigned URL vẫn là JSON chứa URL; chưa có deprecation policy/versioning tự động cho v2 (sẽ là route prefix mới).
- **Tương thích**: mọi endpoint mới nên dùng `@Public`/`@RequirePermissions`/`@SkipRateLimit` rõ ràng; controller không tự dựng body lỗi; nếu cần bỏ qua envelope/idempotency phải có lý do và ghi rõ.

## Phương án thay thế

- **Trả raw object không envelope**: đơn giản nhưng dễ mâu thuẫn giữa các endpoint, khó phân biệt lỗi và khó gắn `meta` nhất quán.
- **JSON:API hoặc envelope `{ success, data, error }`**: chuẩn hóa mạnh hơn nhưng nặng/nhiều boilerplate cho base project; envelope hiện tại đủ tối giản.
- **Rate limit theo sliding window/token bucket**: mượt hơn ở biên cửa sổ nhưng Lua phức tạp hơn; fixed-window đủ cho mục tiêu chống abuse và dễ giải thích với `X-RateLimit-*`.
- **Idempotency lưu DB**: bền vững hơn Redis nhưng tăng ghi/lock DB cho mọi request ghi và cần job dọn; Redis + TTL phù hợp hơn với tính chất cửa sổ ngắn.
- **Idempotency tự động mọi request ghi (không cần header)**: có thể gây chặn nhầm client hợp lệ muốn tạo nhiều bản ghi giống nhau; bắt buộc client chủ động gửi key là chuẩn phổ biến.
