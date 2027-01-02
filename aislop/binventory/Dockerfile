FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS reader
WORKDIR /opt/ocr
RUN apk add --no-cache curl g++ nlohmann-json libseccomp-dev libjpeg-turbo-dev zxing-cpp-dev onnxruntime-dev openssl-dev
RUN source=https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.10.0/onnx \
  && curl -fsSL --retry 3 "$source/PP-OCRv6/det/PP-OCRv6_det_tiny.onnx" -o det.onnx \
  && curl -fsSL --retry 3 https://files.pythonhosted.org/packages/95/6b/9867b4316ef83931a631470c9a79145a4f1206866085363b012b7bf58c75/rapidocr-3.10.1-py3-none-any.whl -o rapidocr.zip \
  && echo 'f42c0fbd294d95eac1a550e131b277dac97462c8025fa4b6c3cec1b7894bd3d5  det.onnx' | sha256sum -c - \
  && echo '2ee479ab844a802aaffb22b8dd3ae05b5a5f73094578cfdd533c16bf8431a31d  rapidocr.zip' | sha256sum -c - \
  && unzip -j rapidocr.zip 'rapidocr-3.10.1.dist-info/licenses/*' && rm rapidocr.zip
COPY binventory/src/reader /reader
RUN cp /reader/*.onnx /reader/NOTICE .
RUN g++ -std=c++20 -O3 -Wall -Wextra -o /usr/local/bin/package-reader /reader/main.cpp \
    -lZXing -lturbojpeg -lonnxruntime -lcrypto -lseccomp
RUN apk add --no-cache py3-pillow font-dejavu && python3 /reader/test.py

FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS build
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY binventory/package.json binventory/
COPY frontend/package.json frontend/
RUN npm install --global "$(node -p "require('./package.json').packageManager")" \
  && pnpm install --frozen-lockfile
COPY frontend frontend
COPY binventory binventory
WORKDIR /app/binventory
RUN mkdir /runtime \
  && cp -RL "$(dirname "$(realpath node_modules/@napi-rs/canvas)")" node_modules/@fontsource node_modules/@fontsource-variable node_modules/zxing-wasm /runtime/
ARG COMMIT=unknown
RUN VITE_BUILD=$COMMIT pnpm run build

FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f
WORKDIR /app
RUN apk add --no-cache libseccomp libturbojpeg zxing-cpp onnxruntime libcrypto3 tesseract-ocr tesseract-ocr-data-eng
COPY --from=reader /opt/ocr /opt/ocr
COPY --from=reader /usr/local/bin/package-reader /usr/local/bin/
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    METRICS_PORT=9090 \
    DATA_DIR=/data
COPY binventory/migrations ./migrations
COPY binventory/LICENSE ./licenses/LICENSE
RUN apk list --installed | sed 's/ \[installed\]$//' | sort > licenses/SYSTEM-PACKAGES.txt
COPY --from=build /app/binventory/dist ./dist
RUN mv dist/licenses/THIRD-PARTY.md licenses/ && rmdir dist/licenses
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
