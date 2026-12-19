import Link from 'next/link'
import { appName, primaryLinks, repoUrl, siteDescription, siteTagline } from '@/lib/shared'

const features = [
  {
    title: '告警不再一条一单',
    body: '按稳定指纹去重，并按主机、源 IP、用户、目的 IP 做实体关联。一次告警风暴归并进已有工单，而不是刷出几百张单。',
  },
  {
    title: '工单状态机是确定的',
    body: '7 个状态、纯函数流转、一张 VALID_TRANSITIONS 表挡住所有非法路径。谁改了什么、什么时候改的，时间线上都在。',
  },
  {
    title: '开源核心，一个镜像',
    body: '社区版以 AGPL-3.0 开源，免费，不限账号数。导入许可证即启用企业版能力，不换镜像、不迁数据、不停机。许可证过期则功能关闭，工单一条不丢。',
  },
]

export default function HomePage() {
  return (
    <main className="flex flex-1 flex-col">
      <section className="mx-auto w-full max-w-5xl px-6 pt-24 pb-16">
        <h1 className="text-5xl font-bold tracking-tight sm:text-6xl">{appName}</h1>
        <p className="mt-4 text-2xl font-medium text-fd-muted-foreground sm:text-3xl">
          {siteTagline}
        </p>
        <p className="mt-6 max-w-2xl text-lg text-fd-muted-foreground">{siteDescription}</p>

        <div className="mt-10 flex flex-wrap gap-3">
          {primaryLinks.map((link, i) => (
            <Link
              key={link.href}
              href={link.href}
              className={
                i === 0
                  ? 'rounded-full bg-fd-primary px-6 py-2.5 font-medium text-fd-primary-foreground transition-opacity hover:opacity-90'
                  : 'rounded-full border border-fd-border px-6 py-2.5 font-medium transition-colors hover:bg-fd-accent'
              }
            >
              {link.title}
            </Link>
          ))}
          <a
            href={repoUrl}
            className="rounded-full border border-fd-border px-6 py-2.5 font-medium transition-colors hover:bg-fd-accent"
          >
            GitHub
          </a>
        </div>
      </section>

      <section className="mx-auto grid w-full max-w-5xl gap-4 px-6 pb-24 sm:grid-cols-3">
        {features.map((f) => (
          <div key={f.title} className="rounded-xl border border-fd-border bg-fd-card p-5">
            <h2 className="font-semibold">{f.title}</h2>
            <p className="mt-2 text-sm text-fd-muted-foreground">{f.body}</p>
          </div>
        ))}
      </section>
    </main>
  )
}
