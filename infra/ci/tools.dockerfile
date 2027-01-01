FROM docker.io/denoland/deno:2.9.7@sha256:fa335acdf6b72106eda2cb6a8cb5f4187e7630e357467489db4b2e7352d5e432 AS deno
FROM docker.io/library/node:26.13.0-bookworm@sha256:fa52d1669505e29b58c042875b1d65c229e0787a3610fd52869b22b68e480853 AS node
FROM docker.io/library/postgres:19.0@sha256:f8f9045d6c44914ba11f543c384de341695e210d2af440c6b82a409de20a80c6

# The chat photo test runs the real `vips`, which also writes AVIF: that needs the aomenc plugin.
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl ffmpeg fonts-dejavu-core git libatomic1 libheif-plugin-aomenc \
    libstdc++6 libvips-tools openssh-client restic rsync unzip \
    && find /var/lib/apt/lists -mindepth 1 -delete

COPY --from=deno /usr/bin/deno /usr/local/bin/deno
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
    && deno --version && node --version && npm --version && npx --version \
    && git --version && restic version && unzip -v && curl --version && rsync --version && ssh -V \
    && vips --version && vips black /tmp/smoke.avif 16 16 && find /tmp/smoke.avif -delete \
    && ffmpeg -version && ffprobe -version \
    && test -f /usr/share/fonts/truetype/dejavu/DejaVuSans.ttf \
    && psql --version && pg_dump --version && pg_restore --version && pg_isready --version

ENTRYPOINT []
CMD ["bash"]
