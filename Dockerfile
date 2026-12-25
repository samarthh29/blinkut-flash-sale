# Stage 1: one image for all our services. docker-compose.prod.yml picks which one to start.
FROM node:26-alpine AS services
WORKDIR /app
ENV NODE_ENV=production

# Dependencies first: Docker reuses this layer until package-lock.json changes.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Copy only what is needed to run. .env is never copied into the image.
COPY src ./src
COPY db ./db

# Do not run as root.
USER node

# Stage 2: everything in one container, gateway included. Render builds this last stage.
FROM services AS all-in-one
COPY --from=caddy:2-alpine /usr/bin/caddy /usr/local/bin/caddy
COPY deploy/Caddyfile ./deploy/Caddyfile
# Update the tables, then start. "exec" lets our program receive the stop signal.
CMD ["sh", "-c", "node src/inventory/migrate.ts && exec node src/allInOne.ts"]
