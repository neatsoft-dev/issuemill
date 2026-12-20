FROM docker.io/denoland/deno:2.9.7@sha256:fa335acdf6b72106eda2cb6a8cb5f4187e7630e357467489db4b2e7352d5e432 AS deno
FROM docker.io/library/node:26.13.0-bookworm@sha256:fa52d1669505e29b58c042875b1d65c229e0787a3610fd52869b22b68e480853 AS node
FROM docker.io/library/postgres:18.6@sha256:e3d24f6906d0760bf4da0dae872415391ededefad23fd471c47dc53b0ddf3c42

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl git libatomic1 libstdc++6 openssh-client restic rsync unzip \
    && find /var/lib/apt/lists -mindepth 1 -delete

COPY --from=deno /usr/bin/deno /usr/local/bin/deno
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
    && deno --version && node --version && npm --version && npx --version \
    && git --version && restic version && unzip -v && curl --version && rsync --version && ssh -V \
    && psql --version && pg_dump --version && pg_restore --version && pg_isready --version

ENTRYPOINT []
CMD ["bash"]
