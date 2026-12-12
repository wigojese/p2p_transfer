# DRAFT, not built or run (the Docker engine was not running when this was written).
# Build from the repository root:  docker build -f deploy/Dockerfile -t passage .
FROM node:24-slim AS build
WORKDIR /app
COPY . .
RUN npm ci && npm run build -w @passage/web

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787
COPY --from=build /app/package.json /app/package-lock.json ./
COPY --from=build /app/packages ./packages
COPY --from=build /app/services ./services
COPY --from=build /app/apps/web/package.json ./apps/web/package.json
COPY --from=build /app/apps/web/dist ./apps/web/dist
COPY --from=build /app/deploy ./deploy
COPY --from=build /app/node_modules ./node_modules
USER node
EXPOSE 8787
CMD ["node", "deploy/server.mjs"]
