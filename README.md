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

## Deploy lên máy chủ Linux (Docker Compose + nginx)

Mọi thứ chạy trên một máy chủ Linux. Mọi request từ ngoài vào đều đi qua nginx của máy chủ (`deploy/nginx/kpchat.conf`):

| Đường dẫn | Đi tới |
|---|---|
| `/` | giao diện tĩnh ở `/var/www/kpchat` |
| `/api/webhook/facebook`, `/api/webhook/instagram`, `/api/connect/meta/callback` | `integration-fb` (127.0.0.1:4101) |
| `/api/webhook/zalo_oa`, `/api/connect/zalo/callback` | `integration-zalo` (127.0.0.1:4102) |
| `/api/webhook/tiktok`, `/api/connect/tiktok/callback` | `integration-tiktok` (127.0.0.1:4103) |
| `/api/*` còn lại, `/admin/queues` | `backend-api` (127.0.0.1:4000) |
| `/internal/*` | chặn (404) |

Các service khác:
- Backend gọi integration qua hàng đợi Redis và `/internal/*` trong mạng docker, không đi qua nginx.
- `backend-worker`, Postgres và Redis không mở cổng nào.
- Ảnh tải lên nằm ở volume `media`, dùng chung giữa backend và integration-fb, nên không cần R2.
- Giao diện và API cùng tên miền: cookie đăng nhập dùng `SameSite=Lax`, không cần `VITE_API_URL`.

### Lần đầu

Máy chủ cần Docker (có `docker compose`), nginx và certbot. Ví dụ trên Ubuntu:
```bash
sudo apt install -y nginx certbot python3-certbot-nginx
curl -fsSL https://get.docker.com | sh && sudo usermod -aG docker $USER   # đăng xuất rồi đăng nhập lại
```

1. **Lấy mã và cấu hình chung:**
   ```bash
   git clone <repo> kp-chat && cd kp-chat
   cp deploy/.env.example deploy/.env       # sửa DOMAIN và POSTGRES_PASSWORD (chỉ chữ và số)
   ```
2. **Khóa và bí mật của từng service.** Lệnh dưới ghi `deploy/env/<service>.env`, chỉ chủ tệp đọc được. Lệnh sinh:
   - khóa Ed25519 giữa các service;
   - `KPCHAT_SECRET_KEY` riêng cho mỗi service;
   - `AUTH_JWT_SECRET` cho backend.

   ```bash
   docker compose -f deploy/docker-compose.yml build
   docker run --rm --user "$(id -u):$(id -g)" -v "$PWD/deploy/env:/app/deploy/env" kpchat-app npx tsx scripts/keys-gen.ts --out deploy/env
   ```
   Chạy lại lệnh này không đổi khóa đã có. **Sao lưu thư mục `deploy/env`.** Mất `KPCHAT_SECRET_KEY` thì token kênh và khóa AI đã lưu không giải mã được nữa.

   Sau đó thêm khóa của nền tảng vào đúng tệp:
   - `deploy/env/integration-fb.env`:
     - `META_APP_ID`, `META_APP_SECRET`, `META_VERIFY_TOKEN`;
     - tùy chọn `META_LOGIN_CONFIG_ID`, và `META_HUMAN_AGENT=1` chỉ sau khi Meta duyệt Human Agent;
     - chưa có khóa Meta thì integration-fb dùng adapter giả; khi đó đặt `MOCK_SECRET` khác `dev`.
   - `deploy/env/integration-zalo.env`: `ZALO_APP_ID`, `ZALO_APP_SECRET`.
   - `deploy/env/integration-tiktok.env`: `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, `TIKTOK_AUTH_URL`.
   - `deploy/env/backend.env`, đều tùy chọn:
     - `ANTHROPIC_API_KEY` (hoặc nhập sau ở Cài đặt > Khóa AI);
     - `QUEUE_BOARD_PASSWORD` (từ 12 ký tự) để bật `/admin/queues`.
   - Muốn lưu ảnh lên Cloudflare R2 thay cho volume `media`: `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, đặt ở cả `backend.env` và `integration-fb.env`.
3. **nginx và HTTPS:**
   ```bash
   sudo cp deploy/nginx/kpchat.conf /etc/nginx/sites-available/kpchat   # sửa server_name = DOMAIN
   sudo ln -s /etc/nginx/sites-available/kpchat /etc/nginx/sites-enabled/ && sudo nginx -t && sudo systemctl reload nginx
   sudo certbot --nginx -d <DOMAIN>                                     # thêm cổng 443, tự gia hạn
   sudo mkdir -p /var/www/kpchat && sudo chown $USER /var/www/kpchat
   ```
4. **Chạy:** `bash deploy/deploy.sh`. Script build ảnh, chạy 7 service, chép giao diện ra `/var/www/kpchat`. Lúc khởi động, backend tự chạy migration, integration cũng vậy.
5. **Tạo quản trị:**
   ```bash
   docker compose -f deploy/docker-compose.yml exec -e STAFF_PASSWORD='mat-khau-dai' backend-api node apps/backend/dist/staff-create.js --email admin@congty.vn --name "Quản trị" --role admin
   ```
6. **Webhook và callback** của Meta, Zalo, TikTok trỏ về `https://<DOMAIN>/api/webhook/...` và `https://<DOMAIN>/api/connect/.../callback`. Cài đặt > Kênh hiện sẵn các địa chỉ cần dán.
7. **Kiểm tra:**
   - `https://<DOMAIN>/api/health` trả `{"ok":true}`;
   - đăng nhập được giao diện;
   - Cài đặt > Kênh không có cảnh báo đỏ.

   Thử với Page, OA hoặc tài khoản thử riêng, không thử với khách thật.

### Vận hành

- **Cập nhật mã:** `git pull && bash deploy/deploy.sh`. Migration lỗi thì `backend-api` không chạy; xem log, sửa, rồi chạy lại.
- **Log:** `docker compose -f deploy/docker-compose.yml logs -f backend-api` (hoặc `integration-fb`...).
- **Migration:** `docker compose -f deploy/docker-compose.yml exec backend-api node apps/backend/dist/migrate.js status`. Lùi migration gần nhất (chỉ khi thật cần): thay `status` bằng `down`.
- **Lùi mã:** `git checkout <commit cũ> && bash deploy/deploy.sh`. Nếu bản cũ cần lược đồ cũ thì lùi migration trước.
- **Dữ liệu PgStore của bản 3.0 đầu:** migration `20261127-06-from-legacy` tự chép sang bảng mới. Bảng PgStore giữ nguyên để đối chiếu.
- **Sao lưu Postgres:** `docker compose -f deploy/docker-compose.yml exec -T postgres pg_dump -U kp kpchat | gzip > kpchat-$(date +%F).sql.gz`. Nên đặt cron hằng ngày và chép ra ngoài máy chủ, kèm `deploy/env` và volume `media`.

## Khác với 2.0

- **Đăng nhập:** bỏ khóa truy cập chung (`KPCHAT_ACCESS_KEY`) và việc chọn người dùng thử bằng cookie. Nay mỗi người có tài khoản (email + mật khẩu), quản trị quản lý ở Cài đặt > Nhân viên.
- **Gửi tin qua hàng đợi:** nếu integration không trả lời trong `KPCHAT_SEND_WAIT_MS`, nhân viên nhận thông báo lỗi và tin bị hủy, không gửi muộn.
- **Sao lưu:** bỏ sao lưu JSON hằng ngày, thay bằng `pg_dump` Postgres (xem Vận hành), kèm `deploy/env` và volume `media`.
- **Zalo cá nhân (zca-js):** chưa chuyển sang, vẫn tắt theo ràng buộc dự án (`packages/shared/src/guardrails.ts`).
- **Realtime:** giao diện vẫn hỏi định kỳ (polling) và dùng ETag như 2.0.
