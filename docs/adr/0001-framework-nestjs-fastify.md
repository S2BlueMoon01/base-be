# ADR 0001 — Framework: NestJS trên Fastify

- **Trạng thái**: Accepted
- **Ngày**: 2026-12-25

## Bối cảnh

Cần dựng backend REST API TypeScript cho một base project dùng lâu dài: cấu trúc module rõ ràng, dependency injection, validation nhất quán, dễ test và có thể mở rộng sang worker/queue. Nhóm ưu tiên độ ổn định của hệ sinh thái và khả năng đọc hiểu khi dự án lớn dần, đồng thời muốn giảm overhead HTTP để giữ throughput tốt.

## Quyết định

Dùng **NestJS 11** làm framework chính, chạy trên **Fastify 5** (`@nestjs/platform-fastify`) thay vì Express mặc định.

- DI/guard/interceptor/pipe/filter của Nest làm nơi tập trung cross-cutting concerns: `AuthGuard`, `RateLimitGuard`, `PermissionsGuard`, `IdempotencyInterceptor`, `ResponseEnvelopeInterceptor`, `AllExceptionsFilter`, `ZodValidationPipe` đăng ký toàn cục trong `AppModule`.
- Fastify adapter qua `createApp(env)` trong `src/bootstrap.ts`; cấu hình `trustProxy` theo `TRUST_PROXY`, `bodyLimit` theo `MAX_UPLOAD_BYTES`, ẩn `x-powered-by`.
- Validation bằng `nestjs-zod` + `zod` (thay vì `class-validator`) để dùng chung schema cho DTO, type và validation; object schema loại bỏ key lạ.
- Tài liệu OpenAPI sinh từ metadata zod qua `@nestjs/swagger` + `patchNestJsSwagger()`; bật/tắt bằng `SWAGGER_ENABLED`.
- Router theo prefix `/api/v1`, trừ các endpoint hạ tầng (`/health`, `/health/ready`, `/metrics`, `/docs`).

## Hệ quả

- **Tích cực**: cấu trúc module rõ (`src/modules/<name>/`), dễ tách `AppModule` cho API và `WorkerModule` cho worker; Fastify cho throughput/latency tốt; zod đảm bảo type an toàn từ request tới service; dễ viết unit test cho guard/service và e2e test bằng `app.inject()` không cần mở cổng.
- **Tiêu cực**: hệ sinh thái plugin Nest trên Fastify ít hơn Express (một số middleware Express không dùng trực tiếp được, phải viết dạng `onRequest`/`preHandler` hook hoặc wrap); nhiều khái niệm mặc định của Nest (decorators, DI theo constructor, module) tạo learning curve; một số thư viện (Swagger, multipart) cần cấu hình thêm.
- **Ràng buộc kèm theo**: giữ `ZodValidationPipe` toàn cục; không dùng DTO `class-validator`; controller mỏng, logic ở service; mọi lỗi nghiệp vụ ném `AppError` để `AllExceptionsFilter` map nhất quán.

## Phương án thay thế

- **Express thuần**: đơn giản, phổ biến nhưng phải tự dựng DI, validation, docs, cấu trúc module; khó giữ chuẩn khi dự án mở rộng.
- **NestJS trên Express**: hệ sinh thái middleware phong phú hơn nhưng throughput/latency thấp hơn Fastify; Fastify đã đủ chín cho nhu cầu REST hiện tại.
- **Fastify thuần + `fastify-type-provider-zod`**: nhẹ và nhanh hơn nữa nhưng thiếu DI/guard/interceptor đồng bộ của Nest, phải tự tổ chức kiến trúc.
- **Hono**: hiện đại và nhanh, nhưng hệ sinh thái Node server/guard/queue và kinh nghiệm đội ngũ ít hơn Nest.
