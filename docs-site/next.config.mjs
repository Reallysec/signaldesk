import { createMDX } from 'fumadocs-mdx/next';

const withMDX = createMDX();

/** @type {import('next').NextConfig} */
const config = {
  output: 'export',
  reactStrictMode: true,
  // 静态导出没有运行时图片优化服务，next/image 必须走原图。
  // 截图在构建前由 scripts/optimize-screenshots.mjs 压成 1440 宽的 WebP。
  images: { unoptimized: true },
};

export default withMDX(config);
