#!/usr/bin/env bash
# Build và chạy lại KP Chat trên máy chủ, rồi chép giao diện ra cho nginx. Chạy lại an toàn mỗi lần cập nhật mã.
#   ./deploy/deploy.sh            (WEB_DIR mặc định /var/www/kpchat, user hiện tại phải ghi được vào đó)
set -euo pipefail
cd "$(dirname "$0")"
WEB_DIR="${WEB_DIR:-/var/www/kpchat}"

for f in .env env/backend.env env/integration-fb.env env/integration-zalo.env env/integration-tiktok.env; do
  [ -f "$f" ] || { echo "Thiếu deploy/$f (xem README, mục Deploy lên một máy chủ Linux)"; exit 1; }
done

docker compose build
docker compose up -d --remove-orphans
# Giao diện đã build trong ảnh: chép ra thư mục nginx đọc (giữ tệp assets cũ để người đang mở trang cũ không lỗi)
docker compose cp backend-api:/app/apps/frontend/dist/. "$WEB_DIR/"
docker compose ps
