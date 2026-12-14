FROM scratch AS cairn-source
ARG CAIRN_REPO=https://github.com/NassarX/cairn.git
ARG CAIRN_REF=v0.1.0
ADD ${CAIRN_REPO}#${CAIRN_REF} /

FROM node:24.23.0-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY --from=cairn-source /packages/cairn /opt/cairn
RUN cd /opt/cairn \
  && npm ci --ignore-scripts --omit=dev \
  && printf '#!/bin/sh\nexec node /opt/cairn/src/cli.ts "$@"\n' > /usr/local/bin/cairn \
  && chmod 755 /usr/local/bin/cairn
COPY sync.sh /usr/local/lib/cairn-sync.sh
USER node
CMD ["sh", "/usr/local/lib/cairn-sync.sh"]
