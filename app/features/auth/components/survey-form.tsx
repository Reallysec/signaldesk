// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 结案满意度评价：旧前端 features/survey/index.tsx 的移植。公开页，凭邮件链接里的
 * token，不需要登录。接口 GET/POST /api/open/survey/:token，无效 / 过期 / 已提交
 * 后端统一回 404，前端只有「无效」一种说法。
 */

import { useEffect, useState } from "react"
import { StarIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { useLanguage } from "@/context/language-provider"
import { cn } from "@/lib/utils"

interface SurveyContext {
  ticketNumber: string
  title: string
}

const SCORES = [1, 2, 3, 4, 5]

export function SurveyForm({ token }: { token: string }) {
  const { t } = useLanguage()
  const [ctx, setCtx] = useState<SurveyContext | null>(null)
  const [invalid, setInvalid] = useState(!token)
  const [score, setScore] = useState(0)
  const [hover, setHover] = useState(0)
  const [comment, setComment] = useState("")
  const [submitting, setSubmitting] = useState(false)
  const [done, setDone] = useState(false)

  useEffect(() => {
    if (!token) return
    // 公开接口不带会话，直接 fetch，不走会自动续签的 apiFetch
    fetch(`/api/open/survey/${encodeURIComponent(token)}`)
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("invalid"))))
      .then((body) => setCtx(body.data))
      .catch(() => setInvalid(true))
  }, [token])

  async function submit() {
    setSubmitting(true)
    try {
      const res = await fetch(`/api/open/survey/${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ score, comment: comment.trim() || undefined }),
      })
      if (!res.ok) {
        setInvalid(true)
        return
      }
      setDone(true)
    } finally {
      setSubmitting(false)
    }
  }

  if (invalid) {
    return <p className="text-sm text-destructive">{t("survey.invalid")}</p>
  }
  if (done) {
    return <p className="text-sm text-muted-foreground">{t("survey.thanks")}</p>
  }
  if (!ctx) {
    return <p className="text-sm text-muted-foreground">{t("survey.loading")}</p>
  }

  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm text-muted-foreground">
        <span className="font-mono">{ctx.ticketNumber}</span> · {ctx.title}
      </p>

      <div
        className="flex justify-center gap-2"
        role="radiogroup"
        aria-label={t("survey.score")}
        onMouseLeave={() => setHover(0)}
      >
        {SCORES.map((n) => (
          <button
            key={n}
            type="button"
            role="radio"
            aria-checked={score === n}
            aria-label={t("survey.scoreLabel", String(n))}
            className="rounded-md p-1 transition-colors hover:bg-accent"
            onMouseEnter={() => setHover(n)}
            onClick={() => setScore(n)}
          >
            <StarIcon
              aria-hidden="true"
              className={cn(
                "size-8",
                n <= (hover || score) ? "fill-warning text-warning" : "text-muted-foreground"
              )}
            />
          </button>
        ))}
      </div>

      <Textarea
        placeholder={t("survey.commentPlaceholder")}
        value={comment}
        maxLength={2000}
        rows={4}
        className="min-h-32 bg-background"
        onChange={(event) => setComment(event.target.value)}
      />

      <Button className="w-full" disabled={score === 0 || submitting} onClick={submit}>
        {t("survey.submit")}
      </Button>
    </div>
  )
}
