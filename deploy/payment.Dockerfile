# The cloud payment service (server/payment-service.ts) for photobooth-vt.reddie.id. It holds the
# Midtrans keys and nothing else: no database, no photos. Build from the repository root:
#
#   docker build -f deploy/payment.Dockerfile -t photobooth-payment .
#   docker run -d --restart unless-stopped -p 127.0.0.1:8080:8080 --env-file payment.env photobooth-payment
#
# payment.env holds PAYMENT_SERVICE_TOKENS, MIDTRANS_SERVER_KEY and MIDTRANS_SIGNATURE_KEY. Put
# HTTPS in front (deploy/payment-nginx.conf): Midtrans posts only to HTTPS on port 443.

FROM node:24-bookworm-slim AS build
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@9.15.9 --activate
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build:payment

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PORT=8080 PAYMENT_DATA_DIR=/data
COPY --from=build /app/dist-payment ./dist-payment
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + process.env.PORT + '/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "dist-payment/payment-service.js"]
