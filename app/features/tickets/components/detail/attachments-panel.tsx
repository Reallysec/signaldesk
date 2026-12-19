// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 附件面板：旧页 attachments-section.tsx 的移植。上传（隐藏的 file input）、
 * 下载（新开标签走后端 download 接口，鉴权靠 Cookie）、删除（AlertDialog 确认）。
 */

import { useRef, useState } from "react"
import { DownloadIcon, PaperclipIcon, Trash2Icon, UploadIcon } from "lucide-react"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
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
import { Button } from "@/components/ui/button"
import { formatDateTime, useDateLocale } from "@/features/shared/date-time"
import { formatBytes } from "@/features/shared/markdown"

import {
  attachmentDownloadUrl,
  useDeleteAttachment,
  useUploadAttachment,
  type TicketAttachment,
} from "../../api"
import { PanelEmpty, Section } from "./section"

export function AttachmentsPanel({
  ticketId,
  attachments,
  frame,
}: {
  ticketId: string
  attachments: TicketAttachment[]
  /** 详情页用：渲染成 Frame 卡片 */
  frame?: boolean
}) {
  const { t} = useLanguage()
  const dateLocale = useDateLocale()
  const upload = useUploadAttachment(ticketId)
  const remove = useDeleteAttachment(ticketId)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<TicketAttachment | null>(null)

  function handleFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ""
    if (!file) return
    upload.mutate(file, {
      onSuccess: () => toast.success(t("detail.uploadSuccess")),
      onError: (e) => toast.error(e instanceof Error ? e.message : t("detail.uploadFailed")),
    })
  }

  const uploadAction = (
    <>
      <input ref={inputRef} type="file" className="hidden" onChange={handleFile} />
      <Button
        type="button"
        size="default"
        variant="outline"
        disabled={upload.isPending}
        onClick={() => inputRef.current?.click()}
      >
        <UploadIcon aria-hidden />
        {upload.isPending ? t("detail.uploading") : t("detail.upload")}
      </Button>
    </>
  )

  return (
    <Section frame={frame}
      label={`${t("detail.tabAttachments")} (${attachments.length})`}
      action={uploadAction}
    >
      {attachments.length === 0 ? (
        <PanelEmpty>{t("detail.noAttachments")}</PanelEmpty>
      ) : (
        <ul className="flex flex-col gap-1">
          {attachments.map((file) => (
            <li key={file.id} className="flex items-center gap-2 text-sm">
              <PaperclipIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium" title={file.filename}>
                  {file.filename}
                </div>
                <div className="truncate text-xs text-muted-foreground">
                  {formatBytes(file.size)} · {file.uploadedByName ?? t("detail.system")} ·{" "}
                  {formatDateTime(file.createdAt, dateLocale)}
                </div>
              </div>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="size-7 shrink-0"
                aria-label={t("common.download", "下载")}
                render={
                  <a
                    href={attachmentDownloadUrl(ticketId, file.id)}
                    target="_blank"
                    rel="noreferrer"
                  />
                }
              >
                <DownloadIcon aria-hidden />
              </Button>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="size-7 shrink-0 text-destructive"
                aria-label={t("common.delete")}
                onClick={() => setDeleteTarget(file)}
              >
                <Trash2Icon aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null)
        }}
      >
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("common.deleteTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget ? t("common.deleteConfirmName", deleteTarget.filename) : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => {
                if (!deleteTarget) return
                remove.mutate(deleteTarget.id, {
                  onSuccess: () => {
                    toast.success(t("detail.deleteSuccess"))
                    setDeleteTarget(null)
                  },
                  onError: (e) =>
                    toast.error(e instanceof Error ? e.message : t("detail.deleteFailed")),
                })
              }}
            >
              {t("common.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Section>
  )
}
