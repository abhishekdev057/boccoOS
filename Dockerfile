# Runs Bocco anywhere Docker runs (Railway, Fly.io, any VPS). State lives in
# Neon Postgres (DATABASE_URL) — no volume needed.
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
COPY src ./src
RUN npm install && npm run build
ENV PORT=3000
EXPOSE 3000
CMD ["node", "dist/server.js"]
