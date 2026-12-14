# syntax=docker/dockerfile:1
FROM node:20-alpine
WORKDIR /app/changelog-worker
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY --from=shopify_contract . /app/events-service/contracts/
ENV NODE_ENV=production
USER node
CMD ["node", "src/worker.js"]
