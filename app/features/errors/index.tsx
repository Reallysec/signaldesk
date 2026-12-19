// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 错误页（404 / 500 / 403 / 401 / 维护态）。
 *
 * 文案与行为照搬旧前端 src/features/errors/*，外观按模板的设计语言重做：
 * 旧版把状态码渲染成 text-[7rem] 的巨型数字，模板里没有这个尺度 —— 它最大的标题
 * 是 auth-9 的 text-3xl font-semibold。所以状态码降级成标题上方的一行字距拉开的
 * 小字，真正的主标题是那句人话。间距沿用 auth-9 居中列的 gap-8 / gap-2，正文
 * text-base text-pretty text-muted-foreground，按钮用默认 size（模板全站 h-8）。
 *
 * history.go(-1) 只在 onClick 里调用，不在渲染期，SSR 安全。
 */

import type { ReactNode } from "react"

import { useNavigate, useRouter } from "@tanstack/react-router"

import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { useLanguage } from "@/context/language-provider"

function ErrorShell({
  code,
  title,
  description,
  actions,
  className,
}: {
  /** 状态码，标题上方的小字。省略则不渲染那一行。 */
  code?: string
  title: string
  description: string
  actions?: ReactNode
  className?: string
}) {
  return (
    <div className={cn("flex min-h-svh w-full items-center px-6 py-10", className)}>
      <div className="mx-auto flex w-full max-w-96 flex-col items-center gap-8 text-center">
        <div className="flex flex-col items-center gap-2">
          {code ? (
            <span className="text-sm font-medium tracking-[0.25em] text-muted-foreground">
              {code}
            </span>
          ) : null}
          <h1 className="text-3xl leading-tight font-semibold text-balance">
            {title}
          </h1>
          <p className="text-base text-pretty text-muted-foreground">
            {description}
          </p>
        </div>
        {actions ? <div className="flex gap-3">{actions}</div> : null}
      </div>
    </div>
  )
}

/** 返回上一页 + 回到首页，四个错误页共用的那对按钮。 */
function BackActions() {
  const navigate = useNavigate()
  const { history } = useRouter()
  const { t } = useLanguage()

  return (
    <>
      <Button variant="outline" onClick={() => history.go(-1)}>
        {t("error.goBack")}
      </Button>
      <Button onClick={() => navigate({ to: "/" })}>{t("error.backHome")}</Button>
    </>
  )
}

export function NotFoundError() {
  const { t } = useLanguage()
  return (
    <ErrorShell
      code={t("error.404Title")}
      title={t("error.404Subtitle")}
      description={t("error.404Desc")}
      actions={<BackActions />}
    />
  )
}

export function GeneralError({
  className,
  minimal = false,
}: {
  className?: string
  /** 内嵌在页面里用（比如某个 section 出错），去掉状态码和按钮，只留文字。 */
  minimal?: boolean
}) {
  const { t } = useLanguage()
  return (
    <ErrorShell
      className={cn(minimal && "min-h-0 py-8", className)}
      code={minimal ? undefined : t("error.500Title")}
      title={t("error.500Subtitle")}
      description={t("error.500Desc")}
      actions={minimal ? undefined : <BackActions />}
    />
  )
}

export function ForbiddenError() {
  const { t } = useLanguage()
  return (
    <ErrorShell
      code={t("error.403Title")}
      title={t("error.403Subtitle")}
      description={t("error.403Desc")}
      actions={<BackActions />}
    />
  )
}

export function UnauthorisedError() {
  const { t } = useLanguage()
  return (
    <ErrorShell
      code={t("error.401Title")}
      title={t("error.401Subtitle")}
      description={t("error.401Desc")}
      actions={<BackActions />}
    />
  )
}

export function MaintenanceError() {
  const navigate = useNavigate()
  const { t } = useLanguage()
  return (
    <ErrorShell
      code={t("error.503Title")}
      title={t("error.503Subtitle")}
      description={t("error.503Desc")}
      // 旧版这里是一个没有任何 handler 的 Learn more 按钮，模板不允许上线一个
      // 点了没反应的控件，换成能用的「回到首页」。
      actions={
        <Button onClick={() => navigate({ to: "/" })}>
          {t("error.backHome")}
        </Button>
      }
    />
  )
}
