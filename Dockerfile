# The booth server. Run it with deploy/docker-compose.yml, which adds the database and publishes
# BOOTH_ONLY_PORT on the booth computer alone (see scripts/booth-only.mjs).

# ---------- build: install, fetch the camera models, bundle ----------
FROM node:24-bookworm-slim AS build
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@9.15.9 --activate
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
# The face, hand and background models ship inside the image, so a booth without internet
# still tracks. Building needs internet once for this step.
RUN pnpm models && pnpm build

# ---------- run: Node and the built app, nothing from npm ----------
FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production \
    PORT=4173 \
    HOST=0.0.0.0 \
    PHOTO_DATA_DIR=/data
COPY --from=build /app/dist ./dist
COPY --from=build /app/dist-server ./dist-server
COPY --from=build /app/scripts/serve.mjs /app/scripts/camera-proxy.mjs /app/scripts/rtsp-bridge.mjs /app/scripts/ai-config.mjs /app/scripts/face-generate.mjs /app/scripts/qris-mutations.mjs /app/scripts/booth-only.mjs /app/scripts/photo-gallery.mjs ./scripts/
# ffmpeg turns RTSP cameras into MJPEG the browser can show and gphoto2 reads a USB DSLR
# (scripts/rtsp-bridge.mjs). cups-client gives the print agent lp and lpstat for the cups service.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg gphoto2 cups-client && rm -rf /var/lib/apt/lists/*
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 4173
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + process.env.PORT + '/api/delivery-config').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "scripts/serve.mjs"]
