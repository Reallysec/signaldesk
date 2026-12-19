// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 建窗口 / 静默前的命中预估：先拿最近 7 天告警算一遍会命中多少，命中比例过高（后端 BROAD_MATCH_RATIO）
 * 弹二次确认，写清其中有多少 HIGH+ —— 一条配宽了的规则会把真问题一起压掉。
 * 预估本身失败不挡保存（后端仍会校验匹配条件）。
 */

import { useState, type ReactNode } from "react"

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { useLanguage } from "@/context/language-provider"

import { usePreviewMatcher, type AlertMatcher, type MatcherPreview } from "./api"

export function usePreviewGate(): {
  gate: (matcher: AlertMatcher, includeSecurity: boolean, run: (preview: MatcherPreview | null) => void) => void
  checking: boolean
  dialog: ReactNode
} {
  const { t } = useLanguage()
  const preview = usePreviewMatcher()
  const [pending, setPending] = useState<{ preview: MatcherPreview; run: (p: MatcherPreview) => void } | null>(null)

  const gate = (matcher: AlertMatcher, includeSecurity: boolean, run: (p: MatcherPreview | null) => void) => {
    preview.mutate(
      { matcher, includeSecurity },
      {
        onSuccess: (p) => {
          if (p?.broad) setPending({ preview: p, run })
          else run(p ?? null)
        },
        onError: () => run(null),
      }
    )
  }

  const p = pending?.preview
  const dialog = (
    <AlertDialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) setPending(null)
      }}
    >
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>{t("alertPolicy.preview.broadTitle")}</AlertDialogTitle>
          <AlertDialogDescription>
            {p
              ? t(
                  "alertPolicy.preview.broadDesc",
                  String(p.matched),
                  String(p.total),
                  String(Math.round((p.matched / Math.max(p.total, 1)) * 100)),
                  String(p.matchedHigh)
                )
              : null}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() => {
              const target = pending
              setPending(null)
              if (target) target.run(target.preview)
            }}
          >
            {t("alertPolicy.preview.confirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )

  return { gate, checking: preview.isPending, dialog }
}

/** 保存成功的提示里带上预估，让人知道这条规则大概会压多少 */
export function previewToast(t: (key: string, ...args: string[]) => string, p: MatcherPreview | null): string | undefined {
  return p ? t("alertPolicy.preview.saved", String(p.matched), String(p.total), String(p.matchedHigh)) : undefined
}
