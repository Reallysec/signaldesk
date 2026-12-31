# syntax=docker/dockerfile:1.7

# ─────────────────────────────────────────────────────────────
#  Stage 1 — build
#  Debian-based Node so the generated Prisma engines match the
#  distroless runtime (glibc + debian-openssl-3.0.x).
# ─────────────────────────────────────────────────────────────
FROM node:24-bookworm-slim AS builder
WORKDIR /app

# openssl is needed by the Prisma engine download during `prisma generate`.
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# Install dependencies first for cache efficiency
COPY package.json package-lock.json .npmrc* ./
COPY prisma ./prisma/
RUN --mount=type=cache,id=npm-builder,target=/root/.npm \
    npm ci

# Generate Prisma Client (engines placed in node_modules/.prisma)
RUN npx prisma generate

# Copy source and build client + server bundles
COPY . .
# seed 也打成 JS：运行镜像没有 tsx（devDependency），SEED_ON_BOOT 靠它
RUN npm run build:client \
 && npm run build:server \
 && npm run build:seed \
 && mkdir -p /app/empty-dir /app/dist-premium

# ─────────────────────────────────────────────────────────────
#  Stage 2 — production deps only (separate stage keeps
#  dev-only packages out of the final image)
# ─────────────────────────────────────────────────────────────
FROM node:24-bookworm-slim AS prod-deps
WORKDIR /app

# 没有 openssl，Prisma 会按 1.1.x 下载迁移引擎，而运行镜像是 3.0.x：
# 启动时就得联网补下载，断网主机迁移失败、起不来。
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json .npmrc* ./
COPY prisma ./prisma/
RUN --mount=type=cache,id=npm-prod,target=/root/.npm \
    npm ci --omit=dev

# Copy the freshly-generated Prisma artifacts from the builder so the
# runtime uses the exact same engines that were built against.
COPY --from=builder /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=builder /app/node_modules/@prisma/client ./node_modules/@prisma/client
# 删掉运行时没人读的文件，镜像从 198 MB 降到 111 MB（压缩后）。容器里只跑服务端、seed 和 prisma migrate deploy / resolve：
#   - source map、类型声明；
#   - Prisma 给其他运行环境和数据库准备的引擎。查询只用 .prisma/client 里的那份引擎加 runtime/library.js，
#     迁移只用 @prisma/engines 里的 schema-engine；prisma generate / studio 在镜像里因此不可用。
#     迁移命令启动时也要求 @prisma/engines 里有查询引擎，缺了会联网下载，所以换成指向同一份的软链接；
#   - react-start 带进来的构建工具（产物已经打好，运行时不加载）。
# 升级 Prisma 大版本后要复核这份清单；build-release.sh 会断网跑一次迁移和一次查询来把关。
RUN find node_modules -type f \( -name '*.map' -o -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' \) -delete \
 && rm -rf node_modules/@prisma/client/runtime/query_* \
           node_modules/@prisma/client/runtime/binary.* \
           node_modules/@prisma/client/runtime/react-native.* \
           node_modules/prisma/libquery_engine-* \
           node_modules/prisma/build/query_* \
           node_modules/prisma/prisma-client \
           node_modules/@tanstack/start-plugin-core \
           node_modules/prettier \
 && for f in node_modules/@prisma/engines/libquery_engine-*; do \
      cmp "$f" "node_modules/.prisma/client/${f##*/}" && ln -sf "../../.prisma/client/${f##*/}" "$f" || exit 1; \
    done

# ─────────────────────────────────────────────────────────────
#  updater 侧车（docker build --target updater）—— 后台「立即安装」的执行端
#  只有它挂 docker.sock，跑 rst-update.sh --verify-install；app 用共享密钥在 internal 网络上调它。
#  bash / docker CLI / compose 插件 / curl 在这里（构建机）装好，随交付包 docker save 出去，
#  客户机离线 docker load 即可，不在客户机上 apk add。coreutils：rst-update.sh 拷暂存文件用 GNU dd 的 iflag=nofollow,nonblock（BusyBox 没有）。
#  放在 runner 之前：不带 --target 的 docker build 仍然只产出 app 镜像（最后一个阶段）。
# ─────────────────────────────────────────────────────────────
# alpine 分支钉死(3.22),docker CLI / compose 钉到 minor:CLI 28.3 仍能与 install.sh 要求的最老 Engine 24
# (API 1.43)协商;换 alpine 分支或 CLI 大版本前,先在最老受支持的 Engine 上演练一次一键安装(release-checklist)。
# 用 alpine 自带的 nodejs（3.22 是 Node 22 LTS），不用 node 官方镜像：后者还带 npm、yarn、头文件和更大的 node，
# 压缩后多约 28 MB。server.mjs 只用 node 内置模块。
FROM alpine:3.22 AS updater
LABEL org.opencontainers.image.source="https://github.com/reallysec/signaldesk" \
      org.opencontainers.image.title="SignalDesk updater" \
      org.opencontainers.image.licenses="AGPL-3.0-only"
RUN apk add --no-cache nodejs bash coreutils curl "docker-cli~28.3" "docker-cli-compose~2.36"
COPY scripts/rst-update.sh /usr/local/bin/rst-update.sh
COPY docker/updater/server.mjs /opt/updater/server.mjs
# 以 root 跑：要读写 docker.sock、在安装目录里写 .env / .rst-update。挂了 sock 本来就等于宿主 root，
# 换非 root 用户并不能缩小这个边界，边界靠「只做一件事 + 令牌 + 复核」。
CMD ["node", "/opt/updater/server.mjs"]

# ─────────────────────────────────────────────────────────────
#  Stage 3 — runtime (distroless, no shell, non-root)
#  gcr.io/distroless/nodejs24-debian12 ships glibc + node; we
#  intentionally pick the :nonroot variant so the app runs as UID 65532.
# ─────────────────────────────────────────────────────────────
FROM gcr.io/distroless/nodejs24-debian12:nonroot AS runner
# 只有开源核心时是 AGPL；带企业模块构建官方镜像时传入
# "AGPL-3.0-only AND LicenseRef-SignalDesk-Commercial"，企业模块适用 LICENSE-COMMERCIAL.md。
ARG IMAGE_LICENSES=AGPL-3.0-only
# GHCR 按这个标签决定包页面挂在哪个仓库。不写的话挂到
# 执行推送的那个仓库。
LABEL org.opencontainers.image.source="https://github.com/reallysec/signaldesk" \
      org.opencontainers.image.title="SignalDesk" \
      org.opencontainers.image.licenses="${IMAGE_LICENSES}"
WORKDIR /app

ENV NODE_ENV=production \
    PORT=3000

# App bundles + Prisma CLI (needed by entrypoint for `migrate deploy`)
COPY --from=builder --chown=nonroot:nonroot /app/dist ./dist
COPY --from=builder --chown=nonroot:nonroot /app/dist-server ./dist-server
# SEC-CC-1 密封特征(密文)。premium 明文从不进上下文/镜像;此处只 ship .sealed。
# 社区版源码没有 dist-premium/,构建阶段 mkdir -p 保证这里拷的是空目录而不是失败。
COPY --from=builder --chown=nonroot:nonroot /app/dist-premium ./dist-premium
COPY --from=builder --chown=nonroot:nonroot /app/prisma ./prisma
COPY --from=prod-deps --chown=nonroot:nonroot /app/node_modules ./node_modules
COPY --chown=nonroot:nonroot package.json ./
COPY --chown=nonroot:nonroot docker/entrypoint.mjs /app/docker/entrypoint.mjs
# 附件本地存储(STORAGE_LOCAL_ROOT)与许可证激活状态(RSTLIC_DATA_DIR)的落盘目录。
# WORKDIR /app 归 root，nonroot 在里面 mkdir 会 EACCES；compose 把具名卷挂到这两个
# 路径时，Docker 会把镜像里已有目录的属主复制到新卷，所以必须在镜像里预建并 chown。
# distroless 没有 shell 跑不了 mkdir，用 COPY 一个空目录代替。
COPY --from=builder --chown=nonroot:nonroot /app/empty-dir /app/uploads
COPY --from=builder --chown=nonroot:nonroot /app/empty-dir /app/data/license

# Distroless has no shell — entrypoint is /nodejs/bin/node by default,
# so CMD is just the script path (runs `node /app/docker/entrypoint.mjs`).
EXPOSE 3000
USER nonroot
CMD ["/app/docker/entrypoint.mjs"]
