// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { useRouter } from "@tanstack/react-router"
import { AlertTriangle, RefreshCw } from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { Button } from "@/components/ui/button"

/**
 * `_app` 路由的 errorComponent。
 *
 * why 不复用「跳登录页」：把网络故障当成会话失效，用户会被登出、丢掉筛选条件和
 * 填了一半的表单，而且看到的提示是「请登录」，完全指错方向。这里明确告诉用户是
 * 连接问题，并给一个重试按钮，会话本身原封不动。
 *
 * why 要判断错误类型：errorComponent 兜的是整棵路由子树，任何子组件的渲染异常
 * 都会落到这里。无条件显示「连不上后端」的话，一个纯前端渲染 bug 也会被报成网络
 * 故障，用户去查网络，开发者在服务端日志里看到的却全是 200，真错误被这层文案盖住。
 * 只有 loader 抛出的 ServerUnreachableError 才是真的连不上。
 */
export function ConnectionError({ error }: { error?: unknown }) {
  const router = useRouter()
  const { t } = useLanguage()

  const err = error instanceof Error ? error : undefined
  // 用 name 而不是 instanceof：错误类定义在路由文件里，跨模块 instanceof 不可靠
  const unreachable = err?.name === "ServerUnreachableError"

  return (
    <div className="flex min-h-svh flex-col items-center justify-center gap-4 p-6 text-center">
      <AlertTriangle className="size-10 text-destructive" aria-hidden="true" />
      <h1 className="text-xl font-semibold">
        {unreachable
          ? t("error.serverUnreachableTitle")
          : t("error.unexpectedTitle")}
      </h1>
      <p className="max-w-md text-sm text-muted-foreground">
        {unreachable
          ? t("error.serverUnreachableDesc")
          : t("error.unexpectedDesc")}
      </p>

      {/* 真实错误只在开发构建里展开：生产环境不把堆栈暴露给最终用户 */}
      {!unreachable && import.meta.env.DEV && err && (
        <pre className="max-h-64 max-w-3xl overflow-auto rounded-md border bg-muted p-3 text-start text-xs whitespace-pre-wrap">
          {err.name}: {err.message}
          {err.stack ? `\n\n${err.stack}` : ""}
        </pre>
      )}

      <Button type="button" onClick={() => router.invalidate()}>
        <RefreshCw className="size-4" aria-hidden="true" />
        {t("error.retry")}
      </Button>
    </div>
  )
}
