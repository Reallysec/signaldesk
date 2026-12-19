# SignalDesk 文档站

Fumadocs 16 加 Next 16，`output: 'export'` 静态导出，产物是纯静态目录，
不需要 Node 运行时。目前只有中文。

## 命令

```bash
npm install
npm run dev                    # 开发预览，默认 http://localhost:3000
npm run build                  # 静态导出到 out/
npx serve out -l 4180          # 看构建产物
npm run types:check            # 类型检查
```

`npm run build` 会检出坏的站内链接，改完内容跑一次再提交。

截图流水线（把 PNG 源图目录用 `SHOT_SRC` 传进去）：

```bash
SHOT_SRC=/path/to/screenshots node scripts/optimize-screenshots.mjs
# 2880×1800 的 PNG 缩到 1440 宽、转 WebP q80，输出到 public/img/
# 还可覆盖：SHOT_OUT / SHOT_WIDTH
```

## 目录

| 路径 | 内容 |
|---|---|
| `lib/shared.ts` | 站点身份：产品名、定位、仓库地址、语言、首页按钮 |
| `lib/source.ts` | 内容源适配，`loader()` 提供访问接口 |
| `lib/layout.shared.tsx` | 布局共享选项，从 `shared.ts` 取值 |
| `content/docs/` | 文档页面，`meta.json` 控制侧栏顺序 |
| `app/(home)/` | 首页 |
| `app/docs/` | 文档布局与页面 |
| `app/api/search/route.ts` | 搜索索引，构建期生成静态 JSON |
| `public/img/` | 文档配图，处理好的 WebP |

## 部署

`out/` 是纯静态目录，nginx 直接托管：

```nginx
server {
    listen 443 ssl http2;
    server_name docs.example.com;
    root /srv/docs/signaldesk;

    # 静态导出的目录形式：/docs/usage/sla 对应 docs/usage/sla.html
    location / {
        try_files $uri $uri.html $uri/index.html =404;
    }

    # 带哈希的构建产物可以长缓存，HTML 不行
    location /_next/static/ {
        expires 1y;
        add_header Cache-Control "public, immutable";
    }
}
```

`try_files` 里的 `$uri.html` 不能省。静态导出把 `/docs/usage/sla` 生成为
`docs/usage/sla.html`，只写 `$uri $uri/` 的话所有二级页面都会 404，而首页正常，
这个组合容易被误判为构建产物不完整。

部署时把整个 `out/` 同步过去：

```bash
rsync -a --delete docs-site/out/ 服务器:/srv/docs/signaldesk/
```

`--delete` 是必要的。不加的话上一版删掉的页面仍然留在服务器上，
搜索索引里没有它但直接访问 URL 能打开，内容还是旧的。

## 搜索

`app/api/search/route.ts` 里不指定 `language`。脚手架默认写死 `'english'`，
中文整段不切词，搜「限流」直接 No results。默认的多语言模式按 Unicode 词边界切分，
中英共用一个索引，不要改回去。
