# Runs Bocco anywhere Docker runs (Railway, Fly.io, any VPS).
# Mount a volume at /data — it holds the entire database and all uploads.
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
COPY src ./src
RUN npm install && npm run build
ENV BOCCO_DATA_DIR=/data
ENV PORT=3000
EXPOSE 3000
CMD ["node", "dist/server.js"]
