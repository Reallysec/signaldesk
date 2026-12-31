import { defineConfig } from 'vitest/config'
import path from 'path'

export default defineConfig({
  // tsx 测试文件用自动 JSX runtime，免去每个文件 import React
  oxc: { jsx: { runtime: 'automatic' } },
  test: {
    globals: true,
    environment: 'node',
    include: ['server/**/*.test.ts', 'tests/**/*.test.{ts,tsx}'],
    testTimeout: 15000,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './app'),
    },
  },
})
