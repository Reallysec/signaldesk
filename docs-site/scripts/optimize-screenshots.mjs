// 把 design/screenshots 的 2880×1800 原图压成文档站能用的 WebP。
// why：原图每张 110–290KB PNG，19 张直接进 public/ 会让页面首屏拖到几 MB；
// 文档里的截图只需要看清布局与字段名，1440 宽 + WebP q80 足够，体积掉 ~90%。
// 静态导出（output: 'export'）用不了 next/image 的运行时优化，所以在构建前先压好。
import { readdir, mkdir } from 'node:fs/promises'
import { join, basename, extname } from 'node:path'
import sharp from 'sharp'

// 截图源目录。每个产品的文档站是独立项目，源图未必都在 ../../design/screenshots，
// 所以留一个环境变量：SHOT_SRC=/path/to/screenshots node scripts/optimize-screenshots.mjs
const SRC = process.env.SHOT_SRC || join(import.meta.dirname, '../../design/screenshots')
const OUT = process.env.SHOT_OUT || join(import.meta.dirname, '../public/img')
const WIDTH = Number(process.env.SHOT_WIDTH) || 1440

await mkdir(OUT, { recursive: true })

const files = (await readdir(SRC)).filter((f) => extname(f) === '.png')
let total = 0
for (const f of files) {
  const dest = join(OUT, `${basename(f, '.png')}.webp`)
  const info = await sharp(join(SRC, f))
    .resize({ width: WIDTH, withoutEnlargement: true })
    .webp({ quality: 80 })
    .toFile(dest)
  total += info.size
  console.log(`${basename(dest)}  ${info.width}x${info.height}  ${(info.size / 1024).toFixed(0)}KB`)
}
console.log(`${files.length} images, ${(total / 1024).toFixed(0)}KB total`)
