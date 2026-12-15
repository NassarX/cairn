FROM scratch AS cairn-source
ARG CAIRN_REPO=https://github.com/NassarX/cairn.git
ARG CAIRN_REF=v0.1.0
ADD ${CAIRN_REPO}#${CAIRN_REF} /

FROM qm-sandbox-local:latest
COPY --from=cairn-source /packages/cairn /opt/cairn
RUN cd /opt/cairn \
  && npm ci --ignore-scripts --omit=dev --cache /tmp/npm-cache \
  && rm -rf /tmp/npm-cache \
  && printf '#!/bin/sh\nexec node /opt/cairn/src/cli.ts "$@"\n' > /usr/local/bin/cairn \
  && chmod 755 /usr/local/bin/cairn
