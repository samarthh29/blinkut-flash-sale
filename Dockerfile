# One image for all our services. docker-compose.prod.yml picks which one to start.
FROM node:26-alpine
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
