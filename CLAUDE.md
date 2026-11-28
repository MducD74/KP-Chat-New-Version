# CLAUDE.md: KP Chat 3.0

KP Chat 3.0 dựng lại KP Chat 2.0 (`../KP-Chat-2.0`, Next.js một khối) thành microservices. Giao diện và tính năng phải giữ như 2.0. Tổng quan và cách deploy xem `README.md`.

## Cấu trúc
- `apps/frontend`: React + Vite (cổng 5173). Component chép từ 2.0.
- `apps/backend`: Express 5 + Sequelize, thư mục theo lớp: `config/`, `models/`, `migrations/`, `routes/` → `controllers/` → `services/`, `middlewares/`, `jobs/` (BullMQ), `utils/`. Hai tiến trình dùng chung mã: `src/server.ts` (cổng 4000, ứng dụng ở `src/app.ts`) và `src/worker.ts`. Controller và job gọi `services/` (đọc ghi qua model); `src/lib/` là luật thuần không đụng dữ liệu (phân quyền, SLA, chia khách, lời nhắc chatbot, luật gửi tin...), dùng lại từ 2.0.
- `apps/integration-fb` (4101), `apps/integration-zalo` (4102), `apps/integration-tiktok` (4103).
- `deploy/`: triển khai duy nhất là một máy chủ Linux (Dockerfile chung, `docker-compose.yml`, nginx của máy chủ là cổng vào duy nhất, `deploy.sh`).
  - Thêm đường dẫn công khai mới ở integration (webhook, callback) thì thêm vào `deploy/nginx/kpchat.conf`, nếu không request sẽ vào backend.
  - Biến môi trường mới: giá trị cố định thì đặt ở `deploy/docker-compose.yml`; bí mật thì nằm ở `deploy/env/<service>.env` (không commit) và ghi tên biến vào README, mục Deploy.
- `packages/*`: shared, crypto, service-auth, queue, server-kit, integration-kit, storage. Đây là mã TypeScript dùng trực tiếp (không build riêng), được tsup gói vào từng app.

## Lệnh
```bash
docker compose up -d          # Postgres cổng 5433 (máy đã có Postgres ở 5432), Redis 6379
npm run dev                   # chạy cả 6 tiến trình
npm test                      # mọi workspace; test tích hợp của backend cần Postgres docker đang chạy
npm run typecheck
npm run build
npm run keys:gen              # khóa Ed25519 giữa các service vào apps/*/.env
npm run db:migrate -w @kp/backend   # migration umzug (up | down | status); integration tự chạy migration khi khởi động
npm run staff:create -w @kp/backend -- --email ... --role admin   # mật khẩu qua biến STAFF_PASSWORD
```
Sau khi sửa, chạy `npm test` và `npm run typecheck` ở workspace bị ảnh hưởng.

## Quy tắc bắt buộc
1. **Không sửa `../KP-Chat-2.0`.** Thư mục này chỉ dùng để đối chiếu.
2. **Ràng buộc dự án trong `packages/shared/src/guardrails.ts`:**
   - chatbot không tự gửi tin cho khách (`BOT_AUTO_SEND = false`);
   - không nối Zalo cá nhân bằng zca-js (`ZALO_PERSONAL_ENABLED = false`).

   Đây là hằng số trong mã, không đọc từ biến môi trường. Không bật lại, không thêm công tắc.
3. **Giữ nguyên API của giao diện.** Đường dẫn `/api/...` và dạng dữ liệu trả về phải như 2.0, vì component không bị sửa. Tính năng mới thì thêm route mới.
4. **Tiếng Việt:** chú thích trong mã, thông báo lỗi cho người dùng và tài liệu viết bằng tiếng Việt có dấu, theo giọng văn sẵn có.
5. **Không ghi bí mật** (token, khóa, mật khẩu) vào mã, tài liệu hay log. Mọi tệp `.env` đều nằm trong `.gitignore`. Chỉ commit hoặc push khi người dùng yêu cầu.
6. **Không thử với khách thật:** dùng page, OA hoặc tài khoản thử riêng. Khi chưa có khóa Meta, integration-fb tự dùng adapter giả (webhook kèm header `x-mock-secret: dev`).

## Dữ liệu ở backend
- Service (`src/services/*.service.ts`) truy vấn thẳng model Sequelize trên các bảng chuẩn hóa (`channels`, `channel_members`, `contacts`, `conversations`, `conversation_reads/tasks/logs`, `messages`, `bots`, `bot_drafts`, `knowledge_docs`, `settings`...). Danh sách, tìm kiếm, thống kê viết bằng SQL, không nạp cả bảng vào bộ nhớ.
- Thao tác ghi nhiều bước chạy trong `tx(async (t) => ...)` (`utils/db.ts`), khóa đúng dòng cần sửa bằng `lock: t.LOCK.UPDATE`. Mọi truy vấn bên trong phải truyền `transaction: t`, nếu không sẽ kẹt pool kết nối.
- Cột jsonb: gán giá trị mới (mảng, đối tượng mới), không sửa tại chỗ. Sequelize không thấy thay đổi tại chỗ nên không ghi. Postgres cũng không giữ thứ tự khóa trong jsonb.
- Dạng dữ liệu trả về giao diện phải giống lõi cũ khi qua JSON. `tests/integration/legacy-compare.test.ts` so trực tiếp kết quả của hai bên.
- Bảng PgStore cũ (`channel`, `contact`, `conversation`, `message`, `doc`) chỉ còn để đối chiếu. Dữ liệu trong đó được chép sang bảng mới ở migration `20261127-06-from-legacy` (dùng `seeders/legacy.ts`, cũng dùng cho `scripts/import-json.ts`).
- **Nhân viên:** `STAFF` (`lib/staff.ts`) là mảng sống, nạp lại từ bảng `staff` bằng `refreshStaff()`. Không chụp danh sách vào biến lúc nạp module; dùng `agentUids()`.
- **Test:** `tests/integration/*` chạy trên Postgres thật, mỗi tệp một schema tạm (`tests/helpers/db.ts`, dữ liệu dựng bằng `tests/helpers/factories.ts`). `tests/unit/*` không cần cơ sở dữ liệu. `tests/api/*` kiểm HTTP qua supertest. Mọi test chạy với `tests/test.env`. Test của integration nối backend thật qua `apps/integration-fb/test/helpers.ts` (`useBackend()`).

## Giao tiếp giữa các service
- **Token kênh:** chỉ integration giữ, mã hóa bằng `KPCHAT_SECRET_KEY` riêng của từng service. Backend không bao giờ đọc token. Tình trạng kết nối do integration báo về qua `channel.conn`.
- **Gọi HTTP nội bộ:** chỉ đi qua `/internal/*`, có token service (`ServiceAuth.call`). Route mới phải thêm vào danh sách cho phép (`INTERNAL_ALLOW` ở `routes/internal.ts`). Integration chỉ được đụng kênh thuộc loại mình phụ trách.
- **Hàng đợi:** tên hàng đợi, dạng dữ liệu và ai được gửi vào hàng đợi nào nằm trong `packages/queue`. Luôn dùng `KpQueue` và `kpWorker` (có ký và kiểm phong bì); không tạo `Queue` hay `Worker` trần.
  - `kp-inbound`: integration gửi tin nhận được cho backend.
  - `kp-outbound-*`: backend gửi tin cho integration. Integration trả kết quả gửi làm giá trị của job.
  - `kp-bot`, `kp-cron`: việc nội bộ của backend.
- **Luật gửi tin:** cửa sổ trả lời và hạn mức theo loại kênh nằm ở `packages/shared/src/channelrules.ts`. Backend kiểm các luật này trước khi đưa tin vào hàng đợi.
- **Thêm loại kênh mới:**
  1. Viết adapter ở integration.
  2. Khai báo kênh trong `INTEGRATION_OF` và `CHANNEL_RULES`.
  3. Thêm hàng đợi vào `Q`, `OUTBOUND_OF` và `PRODUCERS`.

## Giao diện (`apps/frontend`)
- Mọi `fetch("/api/...")` đi qua `src/lib/api.ts`. Lớp này gắn token, địa chỉ backend (`VITE_API_URL`, để trống vì giao diện và API cùng tên miền sau nginx) và tự làm mới phiên. Không viết lại cách gọi API trong component.
- `@/core/*` là các tệp nối tới `@kp/shared`. Kiểu dữ liệu API (hộp thư, kênh, thống kê, chatbot...) nằm ở `packages/shared/src/api.ts`; backend và integration re-export từ đó, nên đổi dạng trả về thì sửa ở đây. Giao diện không import gì (kể cả kiểu) từ thư mục backend hay integration. `test/clientsafe.test.ts` kiểm điều này.
- Giữ nguyên CSS và markup của 2.0 (`styles/kpf-base.css`, `components/pages/*.css`). Phần mới viết thêm vào `styles/auth.css` hoặc tệp riêng.

## Môi trường
- Windows, nhưng lệnh viết theo cú pháp bash (Git Bash). Nếu Docker Desktop chưa chạy thì `docker compose` báo lỗi pipe; cần mở Docker Desktop trước.
- `QUEUE_BOARD_PASSWORD` phải dài tối thiểu 12 ký tự thì `/admin/queues` mới bật (tên đăng nhập `admin`).
- Sequelize 6: model ở `apps/backend/src/models`, migration ở `src/migrations` (umzug, liệt kê tĩnh trong `migrations/index.ts`; thêm tệp mới vào cuối danh sách). Không dùng `sequelize.sync()`. BIGINT (thời điểm mili giây) đọc ra số (`pg.types.setTypeParser(20)` ở `config/database.ts`).
- Nhân viên và phiên đăng nhập ở bảng `staff`, `sessions` (`services/auth.service.ts`, `services/staff.service.ts`). Luật phân quyền đọc `STAFF` đồng bộ: middleware đăng nhập và mỗi job gọi `refreshStaff()` trước.
- Integration: dữ liệu ở `channel_tokens`, `oauth_states`, `meta_pick_sessions` qua repository `IntegrationCtx` (`packages/integration-kit/src/ctx.ts`). Test dùng `kvCtx(store)` (kho trong bộ nhớ).
- Express: route trả giá trị qua `handle(...)` (`@kp/server-kit`); lỗi ném `HttpError(status, thông báo)`. Raw body giữ ở `req.rawBody` (kiểm chữ ký webhook, token service).
