FROM node:22-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    APP_VERSION=1.0.0 \
    SEED_DATA=0 \
    PASSWORD_MIN_LENGTH=10 \
    COOKIE_SECURE=1 \
    BACKUP_INTERVAL_HOURS=6 \
    MAX_BACKUPS=28 \
    DATA_DIR=/data \
    DB_FILE=/data/medical.sqlite \
    BACKUP_DIR=/data/backups \
    IMAGES_DB=/data/images.json \
    UPLOAD_DIR=/data/uploads \
    LICENSE_FILE_DIR=/data/license-files \
    TASK_FILE_DIR=/data/task-files

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY deploy ./deploy

RUN mkdir -p /data/backups /data/uploads
EXPOSE 8080
CMD ["node", "deploy/server.js"]
