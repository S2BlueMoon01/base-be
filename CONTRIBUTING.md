# Hướng dẫn đóng góp

Cảm ơn bạn quan tâm đến `base-be`. Tài liệu này mô tả quy ước làm việc để thay đổi dễ review, an toàn và có thể rollback.

## Thiết lập môi trường

```bash
pnpm install              # cài dependency, đồng thời chạy "prepare" để cài husky hooks
cp .env.example .env
docker compose up -d postgres redis mailpit minio minio-init
pnpm prisma:generate
pnpm prisma:migrate
pnpm prisma:seed
pnpm dev
```

Yêu cầu: Node.js >= 22.12, pnpm (repo ghim `pnpm@12.21.0`), Docker cho các dịch vụ nền và integration/e2e test.

## Git hooks (husky v9)

| Hook | Hành vi |
| --- | --- |
| `pre-commit` | `lint-staged`: ESLint `--fix --max-warnings 0` + Prettier cho file staged (`*.ts`, `*.json`, `*.md`, `*.yml`, `*.yaml`). |
| `commit-msg` | `commitlint` kiểm tra Conventional Commits. |
| `pre-push` | `pnpm typecheck` và `pnpm test:unit`. |

Không dùng `--no-verify` để né hook; hãy sửa nguyên nhân gốc. Nếu hook chưa hoạt động sau khi clone, chạy `pnpm exec husky` (hoặc `pnpm install`).

## Branch

- `main`: luôn ở trạng thái deployable; chỉ nhận thay đổi qua Pull Request.
- Branch làm việc ngắn hạn, đặt tên theo dạng:
  - `feat/<mô-tả-ngắn>` — tính năng mới
  - `fix/<mô-tả-ngắn>` — sửa lỗi
  - `refactor/<mô-tả-ngắn>` — tái cấu trúc
  - `docs/<mô-tả-ngắn>` — tài liệu
  - `chore/<mô-tả-ngắn>` — hạ tầng, dependency, CI
- Xóa branch sau khi merge.

## Commit message

Áp dụng [Conventional Commits](https://www.conventionalcommits.org/), kiểm tra bởi commitlint (xem `commitlint.config.mjs`). Viết tiếng Anh, thể mệnh lệnh, mô tả **why** thay vì liệt kê **what**.

Định dạng:

```text
<type>(<scope>): <subject>

[body tùy chọn]

[footer tùy chọn]
```

- `type`: `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`.
- `scope` (tùy chọn): `auth`, `users`, `roles`, `files`, `audit`, `cache`, `queue`, `ci`, `docker`, `deps`...
- Ví dụ:
  - `feat(auth): rotate refresh tokens per family and revoke on reuse`
  - `fix(users): invalidate permissions cache after role change`
  - `docs(runbook): document redis degraded mode`
  - `ci: add trivy image scan gate before promoting digest`

Commit breaking change phải ghi rõ `BREAKING CHANGE:` trong footer. Semantic-release dựa vào commit để sinh tag và CHANGELOG.

Hướng dẫn chi tiết có thể xem `.gitmessage`.

## Quy trình Pull Request

1. Đồng bộ `main` mới nhất và rebase/merge vào branch của bạn.
2. Đảm bảo các kiểm tra cục bộ pass:

   ```bash
   pnpm lint
   pnpm format:check
   pnpm typecheck
   pnpm test:unit
   pnpm test:cov            # kiểm tra ngưỡng coverage
   pnpm test:integration    # cần Docker
   pnpm test:e2e            # cần Docker
   pnpm build
   pnpm knip
   ```

3. Điền đầy đủ PR template.
4. Yêu cầu tối thiểu 1 reviewer (khuyến nghị 2 cho thay đổi auth, RBAC, migration, CI/CD hoặc hạ tầng).
5. Xử lý toàn bộ comment và đảm bảo CI xanh trước khi merge (squash merge để lịch sử `main` sạch, commit message theo Conventional Commits).

### Checklist trước khi mở PR

- [ ] Thay đổi nhỏ, tập trung vào một mục tiêu; tách refactor thuần khỏi thay đổi hành vi.
- [ ] Có unit test cho helper/logic mới; integration/e2e test cho luồng mới hoặc bug fix quan trọng.
- [ ] Không còn `console.*`, `any`, `TODO`, code debug hoặc dead code (`pnpm knip`).
- [ ] Không truy cập `process.env` ngoài `src/config/env.ts` (trừ test/prisma/scripts).
- [ ] Không import xuyên module qua đường dẫn nội bộ — chỉ dùng public exports từ `src/modules/<module>/index.ts`.
- [ ] Nếu thêm biến môi trường: cập nhật `src/config/env.ts`, `.env.example`, docker-compose và bảng trong README.
- [ ] Nếu thay đổi schema Prisma: thêm migration, đánh giá ảnh hưởng dữ liệu/rollback (viết theo hướng forward-only), cập nhật seed/factory nếu cần.
- [ ] Nếu thay đổi kiến trúc hoặc quyết định kỹ thuật đáng kể: thêm/cập nhật ADR trong `docs/adr/`.
- [ ] Không đưa secret, `.env`, token, dữ liệu cá nhân vào code, test, log hay tài liệu.
- [ ] Cập nhật tài liệu liên quan (`README.md`, `docs/*`).

## Kiểm thử

- **Unit test** đặt cạnh file nguồn (`*.spec.ts`), không gọi mạng thật, dùng fake timers và mock boundary (fake Redis ở `src/testing/fake-redis.ts`, mock logger ở `src/testing/mock-logger.ts`).
- **Integration test** (`test/integration/*.int-spec.ts`) dùng Testcontainers Postgres 16 + Redis 7, tự chạy migration và reset/seed dữ liệu trước mỗi test.
- **E2E test** (`test/e2e/*.e2e-spec.ts`) dựng ứng dụng thật bằng `createApp(env)` và gọi qua `app.inject`.
- Coverage tối thiểu: 80% toàn cục (lines/branches/functions/statements), 90% cho `src/modules/auth/**` và `src/infra/cache/**`.

## Quy ước code

- TypeScript strict; ưu tiên type chính xác, tránh `unknown` lan rộng, không dùng `any`.
- Dùng path alias `@/...` cho `src`.
- Validation và type DTO thống nhất bằng zod (`nestjs-zod`).
- Lỗi nghiệp vụ ném `AppError` với `ERROR_CODES`; không tự dựng body lỗi trong controller/service.
- Log qua `AppLogger` (pino), không dùng `console.*`; không log dữ liệu nhạy cảm (logger đã redact các key phổ biến nhưng vẫn phải cẩn trọng).
- Mọi helper dùng chung trong `src/common/helpers/` phải có unit test.
- Không thêm abstraction/feature ngoài yêu cầu; giữ module boundary và public exports tối thiểu.

## Bảo mật

- Báo cáo lỗ hổng bảo mật riêng tư cho maintainer, không mở issue công khai kèm chi tiết khai thác.
- Không commit secret; `gitleaks` và `pnpm audit` chạy trong CI. Nếu vô tình lộ secret, phải thu hồi/xoay ngay và ghi lại sự cố theo `docs/RUNBOOK.md`.

## Branch protection (khuyến nghị cấu hình trên GitHub)

Thiết lập cho branch `main` (Settings → Branches):

- Require a pull request before merging; bắt buộc ít nhất 1 approval (2 cho critical paths); dismiss stale approvals khi có commit mới.
- Require status checks to pass: các job CI `Lint, format, typecheck, knip`, `Unit tests`, `Coverage gate`, `Integration tests (Testcontainers)`, `E2E tests (Fastify inject)`, `Build`, `Security scans (audit, gitleaks, trivy fs)`, `Analyze (javascript-typescript)`.
- Require branches to be up to date before merging.
- Require conversation resolution before merging.
- Require linear history (hoặc chỉ cho phép squash merge).
- Block force pushes và deletions trên `main`.
- Bật Dependabot alerts và security updates; bật secret scanning + push protection.
- Khuyến nghị bật required deployments/reviewers cho environment `production` trong Settings → Environments.
