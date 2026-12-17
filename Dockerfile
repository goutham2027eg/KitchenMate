FROM node:22-bookworm-slim

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build

RUN mkdir -p /app/data

ENV NODE_ENV=production
ENV PORT=5000
ENV DATABASE_PATH=/app/data/kitchenmate.db

EXPOSE 5000

CMD ["node", "dist/server.js"]
