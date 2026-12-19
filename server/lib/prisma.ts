// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { PrismaClient, type Prisma } from '@prisma/client'

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined
}

function resolveLogLevels(): Prisma.LogLevel[] {
  const env = process.env.NODE_ENV
  // Production: errors only — queries flood logs and leak data (params/tables).
  if (env === 'production') return ['error']
  // Dev default: warnings + errors. Opt into query logs via DEBUG_SQL=1 when needed.
  if (process.env.DEBUG_SQL === '1') return ['query', 'error', 'warn']
  return ['error', 'warn']
}

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: resolveLogLevels(),
  })

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma
}
