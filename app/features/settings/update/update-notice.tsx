// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 更新后管理员第一次进后台看到的提示。点「知道了」后所有管理员都不再显示；
 * 只是关掉窗口（Esc / 点外面）不算看过，下次进来还会提示。
 */
import { useRef, useState } from "react"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"

import { useAckUpdateNotice, useUpdateNotice } from "./api"
import { ReleaseNotes } from "./release-notes"

export function UpdateNotice() {
  const { t } = useLanguage()
  const { data } = useUpdateNotice()
  const ack = useAckUpdateNotice()
  const [open, setOpen] = useState(true)
  // 默认会聚焦正文里的第一个链接，说明一长就被滚到中间去了
  const okRef = useRef<HTMLButtonElement>(null)
  if (!data) return null
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="sm:max-w-2xl" initialFocus={okRef} data-testid="update-notice">
        <DialogHeader>
          <DialogTitle>
            {data.from
              ? t("settings.update.noticeTitle", data.from, data.to)
              : t("settings.update.noticeTitleTo", data.to)}
          </DialogTitle>
        </DialogHeader>
        <div className="max-h-[60vh] overflow-y-auto pe-1">
          <ReleaseNotes notes={data.notes} />
        </div>
        <DialogFooter>
          <Button
            ref={okRef}
            disabled={ack.isPending}
            onClick={() =>
              ack.mutate(undefined, {
                onSuccess: () => setOpen(false),
                onError: (err) => toast.error(err.message),
              })
            }
          >
            {t("settings.update.gotIt")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
