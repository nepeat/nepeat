FROM alpine:3.23@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2 AS base
RUN apk add --no-cache ca-certificates

FROM base AS gate
COPY build/gate /gate
USER 10001:10001
ENTRYPOINT ["/gate"]

FROM base AS wiki
RUN apk add --no-cache nginx php84 php84-fpm php84-ctype php84-dom php84-fileinfo \
    php84-gd php84-iconv php84-intl php84-mbstring php84-openssl php84-session \
    php84-simplexml php84-tokenizer php84-xml php84-xmlreader php84-xmlwriter php84-zip \
    php84-zlib
WORKDIR /wiki
RUN wget -qO /tmp/wiki.tgz https://download.dokuwiki.org/src/dokuwiki/dokuwiki-2026-07-14d.tgz \
    && echo '7fcbffd115f53155525f243e591b492198df47c7244fc67a47cbe767e4a608b1  /tmp/wiki.tgz' | sha256sum -c - \
    && tar xzf /tmp/wiki.tgz --strip-components=1 && rm /tmp/wiki.tgz \
    && rm -rf install.php lib/plugins/extension lib/plugins/usermanager lib/plugins/config lib/plugins/acl \
    lib/exe/xmlrpc.php lib/exe/jsonrpc.php lib/exe/openapi.php
COPY php/ ./
COPY rich/plugin/ lib/plugins/rich/
COPY rich/demo.txt /demo.txt
COPY nginx.conf fpm.conf start.sh /
USER 10001:10001
ENTRYPOINT ["sh", "/start.sh"]
