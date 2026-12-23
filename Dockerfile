# Step 1: compile with every dependency (TypeScript, build tools).
FROM node:22-alpine AS build

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY prisma ./prisma
COPY prisma.config.ts ./
RUN npx prisma generate

COPY . .
RUN npm run build

# Step 2: the image that runs, with production dependencies only.
FROM node:22-alpine

WORKDIR /app
ENV NODE_ENV=production

COPY package*.json ./
# --ignore-scripts: skips the dev-only "prepare" hook (husky).
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

# Keep the migration history and the local CLI for the startup check.
COPY prisma ./prisma
COPY prisma.config.ts ./
RUN node_modules/.bin/prisma generate

COPY --from=build /app/dist ./dist

# The API does not need root rights.
USER node
RUN test -x node_modules/.bin/prisma && test -r dist/prisma/prepare-database.js

EXPOSE 3000

CMD ["node", "dist/server.js"]
