FROM node:24-alpine AS build
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN npm install --global "$(node -p "require('./package.json').packageManager")" \
  && pnpm install --frozen-lockfile \
  && mkdir /runtime \
  && cp -RL "$(dirname "$(realpath node_modules/@napi-rs/canvas)")" node_modules/@fontsource node_modules/zxing-wasm /runtime/
COPY . .
ARG COMMIT=unknown
RUN VITE_BUILD=$COMMIT pnpm run build

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    METRICS_PORT=9090 \
    DATA_DIR=/data
COPY migrations ./migrations
COPY src/server/exifless/LICENSE ./licenses/exifless
COPY --from=build /app/dist ./dist
COPY --from=build /runtime ./node_modules
RUN mkdir /data && chown node:node /data
VOLUME /data
USER 1000:1000
EXPOSE 8080 9090
ARG COMMIT=unknown
ENV COMMIT=$COMMIT
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD wget -q -O /dev/null "http://127.0.0.1:$PORT/healthz"
ENTRYPOINT ["node", "--disable-warning=ExperimentalWarning"]
CMD ["dist/server/main.js"]
