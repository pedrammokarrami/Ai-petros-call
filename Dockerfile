# Petros Call: Relay web app + SMS bridge API in one container.
FROM node:24-slim

ENV NODE_ENV=production
WORKDIR /app

COPY package.json ./
RUN npm install --no-audit --no-fund

COPY . .
RUN npm run build

ENV HOST=0.0.0.0
ENV PORT=8080
EXPOSE 8080

CMD ["node", "server/index.mjs"]
