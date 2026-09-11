# syntax=docker/dockerfile:1
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci

FROM node:22-alpine AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine AS runner
WORKDIR /app
RUN apk add --no-cache wget
COPY --from=build /app/dist ./dist
COPY --from=build /app/prisma/schema.prisma ./prisma/schema.prisma
COPY --from=build /app/prisma/migrations ./prisma/migrations
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/scripts/seed-aurora.ts ./scripts/seed-aurora.ts
COPY --from=build /app/scripts/seed-rcm-production-mock.ts ./scripts/seed-rcm-production-mock.ts
COPY rcm_production_mock_data.json ./rcm_production_mock_data.json
COPY package.json ./
EXPOSE 3000
USER node
CMD ["node", "dist/main.js"]
