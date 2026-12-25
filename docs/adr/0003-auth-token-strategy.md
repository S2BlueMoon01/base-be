# ADR 0003 — Chiến lược token xác thực

- **Trạng thái**: Accepted
- **Ngày**: 2026-12-25

## Bối cảnh

API stateless cần xác thực cho cả trình duyệt/SPA và client di động, đồng thời phải hỗ trợ: đăng xuất, thu hồi mọi phiên, vô hiệu hóa tài khoản có hiệu lực ngay, phát hiện tái sử dụng refresh token, và RBAC thay đổi quyền có hiệu lực ngay mà không đợi token hết hạn. Không muốn lưu session server-side cho từng request (scale ngang dễ) nhưng vẫn cần khả năng thu hồi.

## Quyết định

Kết hợp **access token JWT ngắn hạn** + **refresh token opaque xoay vòng theo family, lưu hash trong DB**, kèm **access snapshot lưu Redis**.

### Access token

- JWT ký **HS256** với `JWT_ACCESS_SECRET` (≥ 32 ký tự), kiểm tra `iss`, `aud`, `typ: 'access'`, hạn (mặc định 15 phút).
- Payload gọn: `sub`, `email`, `roles`; **không** chứa permission để tránh token quá lớn và để quyền được giải quyết động.
- `TokenService` map lỗi hết hạn → `TOKEN_EXPIRED`, lỗi khác → `INVALID_TOKEN`.
- Route public vẫn cố gắn user nếu client gửi Bearer hợp lệ (hữu ích cho audit/log); token sai không chặn route public.

### Refresh token

- Chuỗi random 256-bit; DB chỉ lưu **SHA-256 hash** + `family_id`, `expires_at`, `revoked_at`, `replaced_by_id`, `user_id`.
- **Rotation**: mỗi lần refresh thành công, token cũ được đánh dấu thu hồi (`revokedAt`, `replacedById` trỏ token mới) và cấp token mới cùng family trong transaction; dùng conditional `updateMany` với điều kiện `id` + `revokedAt: null` để chống hai refresh đồng thời cùng thắng — bên thua bị xử lý như reuse.
- **Reuse detection**: nếu token đã `revoked_at` nhưng chưa hết hạn → thu hồi **toàn bộ family**, ghi audit `auth.refresh_reuse`, trả `401 REFRESH_TOKEN_REUSE_DETECTED`; token hết hạn → `401 REFRESH_TOKEN_EXPIRED`; user đã xóa mềm → `401 INVALID_REFRESH_TOKEN`; user `DISABLED` → `403 ACCOUNT_DISABLED`.
- `logout` thu hồi token hiện tại (idempotent, `204`); `logout-all` thu hồi mọi token còn hiệu lực của user + audit `auth.logout_all`.

### Hiệu lực quyền & vô hiệu hóa

- `AuthGuard` sau khi verify JWT gọi `AccessControlService.getAccessSnapshot(userId)` (cache Redis `perm:user:<id>`, TTL `PERMISSIONS_CACHE_TTL_SEC` mặc định 60s; miss → DB).
- Snapshot `null` (user đã xóa mềm/không tồn tại) → `401 INVALID_TOKEN`; `active === false` → `403 ACCOUNT_DISABLED` ngay cả khi access token còn hạn.
- `PermissionsGuard` so khớp `@RequirePermissions` với permission trong snapshot (role `admin` nhận toàn bộ permission).
- Cập nhật user đổi `roles`/`status`, xóa user, hoặc cập nhật role → invalidate cache snapshot của các user liên quan (xem ADR 0004).

### Mật khẩu

- **scrypt** (`N=16384, r=8, p=1`, key length 64, salt 16 byte), lưu `scrypt$N$r$p$salt$hash`, so sánh `timingSafeEqual`.
- Đăng nhập sai email/mật khẩu trả cùng `INVALID_CREDENTIALS`; ghi nhận hạn chế timing khi email không tồn tại chưa có dummy hash verify (xem SECURITY.md A07).

## Hệ quả

- **Tích cực**: access token stateless cho phần lớn request; TTL ngắn giới hạn cửa sổ rủi ro; refresh rotation + reuse detection phát hiện và dập đánh cắp token; thu hồi phiên và vô hiệu hóa có hiệu lực nhanh (≤ TTL snapshot hoặc ngay khi invalidate); DB chỉ giữ hash refresh token nên lộ DB không dùng lại được token; client đơn giản (Bearer header + opaque refresh).
- **Tiêu cực**: mỗi request vẫn cần đọc snapshot (cache Redis, miss → DB), nên Redis chết sẽ tăng tải DB nhưng vẫn hoạt động; JWT HS256 dùng chung secret (chưa có key rotation đa key đồng thời — xem RUNBOOK mục 7); chưa có 2FA/OAuth/SSO/API key; không có cơ chế "token family cleanup" định kỳ (bảng refresh token tăng dần, cần job dọn sau này).
- **Vận hành**: xoay `JWT_ACCESS_SECRET` làm access token cũ mất hiệu lực nhưng refresh vẫn dùng được để lấy token mới; thay đổi quyền cần invalidate snapshot (đã làm ở service); scale ngang không cần sticky session.

## Phương án thay thế

- **Session cookie server-side (Redis/DB)**: thu hồi tức thời và đơn giản nhưng mỗi request phụ thuộc store, khó dùng cho mobile/đa client và cần cấu hình CORS/cookie phức tạp.
- **JWT access token dài hạn, không refresh**: đơn giản nhưng không thu hồi được và cửa sổ rủi ro lớn — bị loại.
- **JWT kèm permission trong token**: giảm truy vấn snapshot nhưng quyền thay đổi không hiệu lực ngay, token phình to và khó cập nhật.
- **JWT + blacklist token**: vẫn cần store cho mỗi request, không rõ ưu điểm hơn access snapshot; khó xử lý reuse/rotation.
- **RS256 bất đối xứng**: cho phép phân tách verify key, hợp khi nhiều service; với một API duy nhất, HS256 đơn giản hơn và đủ an toàn khi secret mạnh.
