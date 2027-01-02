FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    SUGAR_DB=/data/sugar.sqlite
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY sugar/server/package.json sugar/server/
COPY frontend/package.json frontend/
RUN npm install --global "$(node -p "require('./package.json').packageManager")" \
  && pnpm install --frozen-lockfile --prod --filter @aislop/sugar-server...
COPY sugar/server sugar/server
RUN mkdir -p /data && chown 1000:1000 /data
WORKDIR /app/sugar/server
EXPOSE 8080
VOLUME /data
USER 1000:1000
CMD ["node", "--import", "tsx", "src/main.ts"]
