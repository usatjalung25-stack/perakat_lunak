FROM node:22-alpine

WORKDIR /app

# Salin manifest dependensi terlebih dahulu untuk caching build
COPY package.json bun.lock* package-lock.json* ./
RUN npm install --no-audit --no-fund

# Salin seluruh kode aplikasi lalu build frontend produksi
COPY . .
RUN npm run build

# Folder permanen untuk fallback file lokal & unggahan jika tanpa Postgres eksternal
RUN mkdir -p /app/data/uploads

ENV NODE_ENV=production
ENV PORT=3000
ENV SIAKAD_DATA_DIR=/app/data

EXPOSE 3000

CMD ["node", "server.ts"]
