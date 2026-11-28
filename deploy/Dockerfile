# Một ảnh dùng chung cho backend (api, worker) và 3 integration; mỗi service chỉ khác lệnh chạy (deploy/docker-compose.yml).
# Giao diện cũng được build trong ảnh này (apps/frontend/dist), deploy.sh chép ra thư mục mà nginx của máy chủ đọc.
FROM node:22-slim
WORKDIR /app
COPY . .
# Không đặt NODE_ENV=production lúc build: npm ci cần devDependencies (tsup, vite) để build
RUN npm ci && npm run build
# Thư mục ảnh tải lên (volume dùng chung giữa backend và integration-fb), thuộc về user node
RUN mkdir -p /data/media && chown node:node /data/media
USER node
ENV NODE_ENV=production
