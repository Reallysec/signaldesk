# Development

How to run SignalDesk from source, test it and build it. To deploy a release instead, see
the [installation docs](https://reallysec.com/en/docs/signaldesk).

## Quick start

Prerequisites: Node 22.12+ (24 LTS recommended), Docker.

```bash
# 1) configuration: fill in DB_PASSWORD, REDIS_PASSWORD, JWT_SECRET (openssl rand -hex 32)
#    and put the same passwords into DATABASE_URL and REDIS_URL
cp .env.example .env

# 2) Postgres + Redis (they read the passwords from .env)
docker compose up -d postgres redis

# 3) dependencies and the Prisma client
npm ci
npm run db:generate

# 4) schema and sample data (dev only). Some triggers and indexes exist only in the migration
#    files, so do not use db:push; db:migrate (migrate dev) would offer to drop those indexes
npm run db:migrate:deploy
npm run db:seed          # Chinese demo tenant
npm run db:seed:en       # English demo tenant (Northwind), safe to re-run

# 5) client :5173 and server :3000
npm run dev
```

Dev logins created by the seeds:

- `signaldesk@reallysec.com` / `Admin@2024`, plus analysts such as `zhang@signaldesk.local` / `Analyst@2024`
- `admin@northwind.demo` / `Admin@2024` (English tenant)

The seed only falls back to these passwords when `NODE_ENV !== production`; in production it
refuses to run without a strong `SEED_ADMIN_PASSWORD`.

## Testing

```bash
npm test                # all vitest suites
npm run test:watch
npm run test:coverage
npm run test:db         # real-database suites (concurrency, terminal states, survey, worklog,
                        # watchers, AI quota); reads DATABASE_URL from .env, skipped by `npm test`
```

`tests/server` includes a static tenant-isolation guard: it scans every `prisma.*` call in
`server/routes/` and fails if a query does not filter by `tenantId`.

## Project structure

```
SignalDesk/
├── app/                     # Frontend (TanStack Start, React 19)
│   ├── features/            # Feature modules: api.ts data layer + components/
│   ├── components/          # Shared UI (ui/ shadcn, reui/ ReUI registry)
│   ├── routes/              # TanStack Router file routes (loaders prefetch, SSR)
│   ├── locales/             # zh.ts / en.ts dictionaries
│   └── lib/                 # api client, auth, utils
├── server/                  # Backend (Hono)
│   ├── routes/              # API routes, Zod-validated
│   ├── services/            # Business logic as pure functions (SLA, state machine, AI)
│   ├── middleware/          # auth, CSRF, rate limit, API keys
│   ├── workers/             # BullMQ workers (notifications, SLA checks, recurring tickets, inbound mail)
│   └── lib/                 # prisma, env, logger, queue, redis
├── prisma/                  # schema.prisma, migrations/, seeds
├── tests/                   # vitest suites
├── docker/entrypoint.mjs    # shell-less boot: migrate, then start
├── deploy/bundle/           # .env.example shipped in the delivery bundle
├── Dockerfile               # builder → prod-deps → distroless runner
├── docker-compose.yml       # dev stack
└── docker-compose.release.yml   # image-tag compose shipped in the bundle (online update)
```

## Scripts

```bash
# development
npm run dev                    # client :5173 + server :3000
npm run dev:client             # Vite only
npm run dev:server             # Hono only (watch mode)

# database
npm run db:generate            # prisma generate
npm run db:migrate             # prisma migrate dev: only to author a new migration; remove any
                               # DROP INDEX on *_trgm it generates
npm run db:migrate:deploy      # prisma migrate deploy (CI / production)
npm run db:push                # push the schema without a migration (throwaway databases only)
npm run db:seed                # prisma/seed.ts
npm run db:seed:en             # prisma/seed-en.ts
npm run db:studio              # Prisma Studio

# build
npm run build                  # client + server
npm run build:client           # → dist/
npm run build:server           # esbuild → dist-server/ (minified, cleaned first)

# quality
npx tsc -p tsconfig.app.json --noEmit      # client types
npx tsc -p tsconfig.server.json --noEmit   # server types
npm run spdx -- --check                    # every source file has an SPDX header
npm test
npm run lint                               # not a CI gate yet: existing files still report errors
```

## Production image

Install and operate the official image as described in [`DEPLOY.md`](../DEPLOY.md). The image is
distroless (no shell, non-root); secrets come from the environment and are never baked into it.

On boot, `docker/entrypoint.mjs` runs `prisma migrate deploy` (`SKIP_MIGRATIONS=1` skips it)
and, with `SEED_ON_BOOT=1`, the seed (requires `SEED_ADMIN_PASSWORD`). `server/lib/env.ts`
exits at boot when `JWT_SECRET` is shorter than 32 characters or a known dev default, or when
`DATABASE_URL` / `REDIS_URL` is missing in production.

Backup, restore, upgrade and rollback: [`docs/operations.md`](./operations.md).
