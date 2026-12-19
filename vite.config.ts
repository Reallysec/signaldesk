import { defineConfig } from 'vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// 前端基座换成 pulse-helpdesk 模板（TanStack Start），源码在 app/。
//
// forwardConsole 显式关掉：模板里记着一次事故，开着会把浏览器 console 转发到
// 服务端、服务端打印又回到浏览器，前缀层层叠加，一条 warning 能在十几秒内把堆
// 吃到 1.78 GB 打死 dev server。
export default defineConfig({
  // 不读 .env：仓库没有 VITE_ 变量，前端只在运行时从 process.env 取值。开着的话
  // .env 里给后端写的 NODE_ENV=development 会被 Vite 当成「要开发构建」，vite build
  // 产物用 jsxDEV，生产进程加载 SSR 产物直接 500（jsxDEV is not a function）。
  envDir: false,
  server: {
    port: Number(process.env.VITE_DEV_PORT) || 5173,
    forwardConsole: false,
    proxy: {
      '/api': {
        // 目标端口可用环境变量覆盖：写死 3000 时，本机只要有别的服务占了
        // 3000（很常见），后端就只能停在那儿，dev 环境整个起不来。
        target: process.env.API_PROXY_TARGET || 'http://localhost:3000',
        changeOrigin: true,
        timeout: 120000,
      },
    },
  },
  preview: { port: Number(process.env.VITE_DEV_PORT) || 5173 },
  // 别名从 tsconfig 的 paths 读，不在这里再写一遍（模板原本就是这么做的）
  resolve: { tsconfigPaths: true },
  plugins: [
    tailwindcss(),
    // 源码目录是 app 而不是 Start 默认的 src
    tanstackStart({ srcDirectory: 'app' }),
    // React 插件必须排在 Start 之后
    react(),
  ],
})
