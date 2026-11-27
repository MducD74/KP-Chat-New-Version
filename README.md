# KP Chat 3.0

KP Chat 3.0 dựng lại KP Chat 2.0 (`../KP-Chat-2.0`, một khối Next.js) thành các dịch vụ riêng. Giao diện và tính năng giữ như 2.0. KP-Chat-2.0 không bị sửa và dùng làm bản đối chiếu.

| Thư mục | Dịch vụ | Cổng local | Việc |
|---|---|---|---|
| `apps/frontend` | React (Vite), trang tĩnh | 5173 | Giao diện KP Chat (chép từ 2.0), màn hình đăng nhập, mục Nhân viên |
| `apps/backend` | API Express + Sequelize, worker BullMQ | 4000 | Hộp thư, kênh, quyền, SLA, chia khách, chatbot, thống kê, khung chat web, đăng nhập |
| `apps/integration-fb` | Express + worker | 4101 | Messenger, Instagram: webhook, đăng nhập Facebook chọn Page, gửi tin, tải lịch sử, sức khỏe kênh |
| `apps/integration-zalo` | Express + worker | 4102 | Zalo OA (Zalo cá nhân vẫn tắt theo ràng buộc dự án) |
| `apps/integration-tiktok` | Express + worker | 4103 | TikTok Business Messaging |
| `packages/shared` | | | Kiểu dữ liệu và logic thuần dùng chung với giao diện (nhãn, giai đoạn, bộ lọc...) |
| `packages/service-auth` | | | Xác thực giữa các dịch vụ: JWT EdDSA, phong bì job có chữ ký |
| `packages/queue` | | | Tên hàng đợi, dạng job, Queue/Worker có kiểm chữ ký |
| `packages/server-kit` | | | Express dùng chung, bảo vệ `/internal/*` |
| `packages/integration-kit` | | | Khung chung cho integration: kho token riêng, client gọi backend, webhook, worker gửi tin, OAuth |
| `packages/crypto`, `packages/storage` | | | Mã hóa token (AES-256-GCM); kho ảnh (Cloudflare R2, hoặc thư mục khi chạy local) |

## Luồng chính

```
Khách nhắn ─> Meta/Zalo/TikTok ─> integration (kiểm chữ ký webhook) ─> hàng đợi kp-inbound ─> backend-worker ghi tin
                                                                                              └─> kp-bot: chatbot soạn nháp
Nhân viên trả lời ─> backend-api (kiểm quyền, cửa sổ trả lời, hạn mức) ─> kp-outbound-fb|zalo|tiktok ─> integration gửi
                     backend chờ kết quả (tối đa KPCHAT_SEND_WAIT_MS) rồi ghi tin với mã của kênh
Giao diện ─(đăng nhập: JWT 15 phút + cookie làm mới)─> backend-api ─(HTTP /internal có token service)─> integration
```

- **Xác thực giữa dịch vụ.** Mỗi dịch vụ có một cặp khóa Ed25519 riêng.
  - **HTTP `/internal/*`:** bên gọi ký JWT sống 60 giây, gắn với method, path và băm body. Bên nhận kiểm chữ ký, kiểm route đó có trong danh sách cho phép, và chặn token dùng lại (`jti` ghi trong Redis). Lộ khóa của một dịch vụ không giả mạo được dịch vụ khác.
  - **Hàng đợi:** mỗi job BullMQ được bọc phong bì có chữ ký. Worker từ chối job sai chữ ký hoặc từ nguồn không được phép.
- **Dữ liệu.** Tất cả dùng một Postgres, mỗi dịch vụ một schema.
  - Backend dùng Sequelize trên các bảng chuẩn hóa (kênh, khách, hội thoại, tin, chatbot...), migration bằng umzug. Danh sách hộp thư, tìm kiếm và thống kê viết bằng SQL; ghi nhiều bước chạy trong giao dịch, khóa đúng dòng cần sửa. Dữ liệu của bản đầu (PgStore) tự được chép sang bảng mới ở migration `20261127-06-from-legacy`.
  - Token kênh chỉ nằm ở integration và được mã hóa bằng khóa riêng của integration đó. Backend không đọc được.

## Chạy trên máy

Cần Node 22 và Docker. Postgres của docker dùng cổng **5433**, để không đụng Postgres đã cài trên máy.

```bash
npm install
docker compose up -d                       # Postgres (5433) + Redis (6379)
npm run keys:gen                           # sinh khóa service vào apps/*/.env
# thêm các biến còn lại vào apps/*/.env theo .env.example
npm run db:deploy -w @kp/backend           # tạo bảng của backend
STAFF_PASSWORD='mat-khau-dai' npm run staff:create -w @kp/backend -- --email admin@congty.vn --name "Quản trị" --role admin --uid admin
npm run dev                                # chạy cả 6 tiến trình
```

Mở http://localhost:5173 và đăng nhập bằng tài khoản vừa tạo. Cài đặt > Nhân viên dùng để thêm người. Nếu không có `META_APP_SECRET`, integration-fb dùng adapter giả để thử toàn luồng mà không cần Meta:

```bash
curl -X POST localhost:4101/api/webhook/facebook -H 'content-type: application/json' -H 'x-mock-secret: dev' \
  -d '{"page":"PAGE_DEMO","user":"u1","name":"Khách thử","mid":"m1","text":"Xin chào"}'
```

Bước 1 (`POST /api/dev/seed`, nút ở hộp thư) tạo sẵn kênh `PAGE_DEMO`. Theo dõi hàng đợi ở http://localhost:4000/admin/queues khi đã đặt `QUEUE_BOARD_PASSWORD` (tên đăng nhập `admin`).

## Kiểm tra

```bash
npm test          # mọi workspace: backend (test tích hợp trên Postgres thật), các integration, frontend
npm run typecheck
npm run perf -w @kp/backend   # đo hộp thư, tìm kiếm, thống kê trên 50.000 hội thoại / 500.000 tin (schema tạm, tự xóa)
npm run build
```

Test của 2.0 được giữ lại và chạy trên mã mới: `tests/unit` (luật thuần), `tests/integration` (service trên Postgres thật, mỗi tệp một schema tạm), `tests/api` (HTTP). Test nào cần Meta, Zalo hoặc TikTok thì nằm ở integration tương ứng, và nối thẳng với service của backend trên Postgres để kiểm cả hai phía.

## Chuyển dữ liệu từ 2.0 hoặc 1.1

```bash
DATABASE_URL=postgresql://... OLD_SECRET_KEY=<khóa 2.0> BACKEND_SECRET_KEY=... FB_SECRET_KEY=... ZALO_SECRET_KEY=... TIKTOK_SECRET_KEY=... \
  npm run import:json -- --file ../KP-Chat-2.0/data/chat.json --media ../KP-Chat-2.0/data/media   # thêm --dry để xem trước
```

Script giải mã token bằng khóa cũ rồi mã hóa lại bằng khóa của từng dịch vụ. Chạy lại không tạo dữ liệu trùng.

2.0 chỉ có người dùng thử, nên script không chuyển nhân viên. Hãy tạo tài khoản với `--uid` trùng mã cũ (`lan`, `hai`...) để giữ người phụ trách của các hội thoại.

## Deploy lên Render

Mọi dịch vụ khai báo trong `render.yaml` (Render Blueprint):

| Dịch vụ | Loại | Chạy |
|---|---|---|
| `kp-db` | Postgres 16 | dữ liệu chung, mỗi dịch vụ một schema (`DB_SCHEMA`: `backend`, `integration_fb`...) |
| `kp-redis` | Key Value | hàng đợi BullMQ (`maxmemoryPolicy: noeviction`, chỉ mạng nội bộ) |
| `kp-frontend` | Static site | `apps/frontend/dist` |
| `kp-backend-api` | Web | `node apps/backend/dist/server.js`, trước mỗi lần deploy chạy `node apps/backend/dist/migrate.js` |
| `kp-backend-worker` | Background Worker | `node apps/backend/dist/worker.js` (nhận tin, chatbot, việc định kỳ) |
| `kp-integration-fb` / `-zalo` / `-tiktok` | Web | `node apps/integration-*/dist/main.js` (tự chạy migration của schema mình khi khởi động) |

Mỗi dịch vụ chỉ build lại khi thư mục của nó, `packages/` hoặc `package-lock.json` đổi.

### Lần đầu

1. **Đẩy mã lên GitHub** (repo riêng tư), rồi vào Render Dashboard > Blueprints > New Blueprint Instance, chọn repo. Render đọc `render.yaml` và hỏi các biến đánh dấu `sync: false`.
2. **Khóa giữa các dịch vụ.** Chạy trên máy:
   ```bash
   npm run keys:gen -- --print
   ```
   Dán `SERVICE_PRIVATE_KEY` và `SERVICE_PEERS` vào đúng từng dịch vụ (backend-api và backend-worker dùng chung khóa của `backend`). Khóa riêng chỉ dán trên Render, không lưu vào repo.
3. **Địa chỉ công khai:**
   - `kp-frontend`: `VITE_API_URL` = địa chỉ của `kp-backend-api`.
   - `kp-backend-api` và `kp-backend-worker`: `KPCHAT_PUBLIC_URL` = địa chỉ của backend (Meta, Zalo, TikTok tải ảnh từ đây), `FRONTEND_URL` = địa chỉ giao diện.
   - Mỗi integration: `PUBLIC_URL` = địa chỉ của chính nó (webhook, callback), `FRONTEND_URL` = địa chỉ giao diện.
4. **Cookie đăng nhập.** Nên dùng tên miền riêng cùng site, ví dụ `chat.congty.vn` (giao diện) và `api.chat.congty.vn` (backend): cookie dùng `SameSite=Lax`. Nếu để cả hai ở `*.onrender.com` thì đặt `AUTH_COOKIE_SAMESITE=none` ở backend; Safari có thể chặn cookie khác site.
5. **Khóa của kênh và dịch vụ ngoài** (nhập ở đúng dịch vụ dùng chúng):
   - `kp-integration-fb`: `META_APP_ID`, `META_APP_SECRET`, `META_VERIFY_TOKEN`, tùy chọn `META_LOGIN_CONFIG_ID` và `META_HUMAN_AGENT=1` (chỉ sau khi Meta duyệt Human Agent). Để trống `META_APP_SECRET` thì integration dùng adapter giả.
   - `kp-integration-zalo`: `ZALO_APP_ID`, `ZALO_APP_SECRET`.
   - `kp-integration-tiktok`: `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, `TIKTOK_AUTH_URL`.
   - Kho ảnh Cloudflare R2: `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` (backend và integration-fb).
   - Chatbot: `ANTHROPIC_API_KEY` (hoặc nhập sau ở Cài đặt > Khóa AI).
   - Tùy chọn: `QUEUE_BOARD_PASSWORD` (từ 12 ký tự) để bật `/admin/queues`.

   `KPCHAT_SECRET_KEY` và `AUTH_JWT_SECRET` do Render tự sinh. **Giữ cố định:** đổi `KPCHAT_SECRET_KEY` của một dịch vụ thì dữ liệu nó đã mã hóa (token kênh, khóa AI) không đọc được nữa.
6. **Webhook và callback** của Meta, Zalo, TikTok trỏ về **integration tương ứng**, không trỏ về backend. Cài đặt > Kênh trong giao diện hiện sẵn các địa chỉ cần dán.
7. **Tạo quản trị đầu tiên** bằng Render Shell của `kp-backend-api`:
   ```bash
   STAFF_PASSWORD='mat-khau-dai' node apps/backend/dist/staff-create.js --email admin@congty.vn --name "Quản trị" --role admin
   ```
8. **Kiểm tra:** `https://<backend>/api/health` trả `{"ok":true}`; đăng nhập giao diện; Cài đặt > Kênh không có cảnh báo đỏ. Thử với Page/OA/tài khoản thử riêng, không thử với khách thật.

### Các lần deploy sau

- Push lên nhánh Render theo dõi là đủ. `kp-backend-api` chạy migration còn thiếu trước khi bản mới nhận traffic; migration lỗi thì Render giữ bản đang chạy.
- Xem migration đã chạy: Render Shell của `kp-backend-api`, `node apps/backend/dist/migrate.js status`.
- Lùi migration gần nhất (chỉ khi thật cần): `node apps/backend/dist/migrate.js down`. Lùi mã: Render Dashboard > Deploys > Rollback; nếu bản cũ cần lược đồ cũ thì lùi migration trước.
- Lần đầu chuyển từ bản 3.0 dùng PgStore: migration `20261127-06-from-legacy` tự chép dữ liệu sang bảng mới. Bảng PgStore giữ nguyên để đối chiếu.

### Gói Free

Gói Free không có Background Worker và không nhận traffic nội bộ: bỏ `kp-backend-worker`, đặt `RUN_WORKER_IN_API=1` ở `kp-backend-api` (worker chạy chung tiến trình), và đổi các biến `*_URL` nội bộ (`INTEGRATION_*_URL`, `BACKEND_URL`) sang địa chỉ công khai `https://kp-....onrender.com`.

## Khác với 2.0

- **Đăng nhập:** bỏ khóa truy cập chung (`KPCHAT_ACCESS_KEY`) và việc chọn người dùng thử bằng cookie. Nay mỗi người có tài khoản (email + mật khẩu), quản trị quản lý ở Cài đặt > Nhân viên.
- **Gửi tin qua hàng đợi:** nếu integration không trả lời trong `KPCHAT_SEND_WAIT_MS`, nhân viên nhận thông báo lỗi và tin bị hủy, không gửi muộn.
- **Sao lưu:** bỏ sao lưu JSON hằng ngày và thay bằng sao lưu của Render Postgres (và versioning của R2).
- **Zalo cá nhân (zca-js):** chưa chuyển sang, vẫn tắt theo ràng buộc dự án (`packages/shared/src/guardrails.ts`).
- **Realtime:** giao diện vẫn hỏi định kỳ (polling) và dùng ETag như 2.0.
