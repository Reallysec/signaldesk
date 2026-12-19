// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `profile-3`.
 * Source: https://reui.io/r/base-nova/profile-3.json (components/image-upload-field.tsx)
 * Preview: https://reui.io/preview/base/profile-3
 *
 * Verbatim. Mechanical changes only:
 *   1. `"use client"` stripped — `components.json` has `rsc: false`.
 *   2. `IconPlaceholder` resolved to its `lucide` prop.
 *   3. 上限跟后端 POST /api/auth/me/avatar 对齐：2MB；`onFileChange` /
 *      `onRemove` 把选中的文件与「移除当前头像」交给父级在保存时提交。
 */

import { useState } from "react"
import { useFileUpload } from "@/hooks/use-file-upload"

import { cn } from "@/lib/utils"
import { useLanguage } from "@/context/language-provider"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { AvatarImage } from "@/features/shared/avatar-image"
import { Trash2Icon, UploadIcon, UserCircle, XIcon } from "lucide-react"
import { Button } from "@/components/ui/button"

const PROFILE_IMAGE_ACCEPT = "image/png,image/jpeg,image/gif"
const PROFILE_IMAGE_MAX_SIZE = 2 * 1024 * 1024

interface ImageUploadFieldProps {
  ariaLabel: string
  inputId?: string
  defaultImage?: string
  alt?: string
  onFileChange?: (file: File | null) => void
  onRemove?: () => void
}

export function ImageUploadField({
  ariaLabel,
  inputId,
  defaultImage,
  alt,
  onFileChange,
  onRemove,
}: ImageUploadFieldProps) {
  const { t } = useLanguage()
  const [removedCurrentImage, setRemovedCurrentImage] = useState(false)
  const [
    { files, errors },
    { clearErrors, removeFile, openFileDialog, getInputProps },
  ] = useFileUpload({
    accept: PROFILE_IMAGE_ACCEPT,
    maxSize: PROFILE_IMAGE_MAX_SIZE,
    onFilesChange: (next) => {
      const picked = next[0]?.file
      onFileChange?.(picked instanceof File ? picked : null)
    },
  })

  const currentFile = files[0] ?? null
  const hasSavedImage = Boolean(defaultImage) && !removedCurrentImage
  const previewUrl =
    currentFile?.preview ?? (hasSavedImage ? (defaultImage ?? null) : null)
  const fileName = currentFile?.file.name
  const hasImage = Boolean(previewUrl)
  const helperText =
    errors[0] ??
    t("account.profile.avatarHelp")

  const handleCancelUpload = () => {
    if (!currentFile) {
      return
    }

    removeFile(currentFile.id)
    clearErrors()
  }

  const handleRemoveImage = () => {
    if (currentFile) {
      removeFile(currentFile.id)
    }

    setRemovedCurrentImage(true)
    clearErrors()
    onRemove?.()
  }

  const handleOpenFileDialog = () => {
    clearErrors()
    openFileDialog()
  }

  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
      {/* Actions */}
      <div className="relative shrink-0">
        <Avatar className="size-16">
          <AvatarImage
            src={previewUrl ?? undefined}
            alt={
              fileName ??
              alt ??
              t("account.profile.avatarAlt")
            }
          />
          <AvatarFallback className="bg-muted text-muted-foreground">
            <UserCircle aria-hidden="true" className="size-5 opacity-60" />
          </AvatarFallback>
        </Avatar>

        {currentFile ? (
          <Button
            type="button"
            variant="outline"
            size="icon-xs"
            onClick={handleCancelUpload}
            className="absolute -top-0.5 -right-0.5 size-5 rounded-full"
            aria-label={t("account.profile.cancelUpload", currentFile.file.name)}
          >
            <XIcon aria-hidden="true" />
          </Button>
        ) : null}
      </div>

      {/* Heading */}
      <div className="flex min-w-0 flex-1 flex-col gap-2.5">
        <div className="min-w-0 space-y-px">
          <h2 className="text-base font-semibold tracking-tight">
            {t("account.profile.avatarTitle")}
          </h2>
          <p
            className={cn(
              "text-sm",
              errors[0] ? "text-destructive" : "text-muted-foreground"
            )}
          >
            {helperText}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative inline-flex">
            <Button
              type="button"
              size="sm"
              onClick={handleOpenFileDialog}
              aria-haspopup="dialog"
            >
              <UploadIcon aria-hidden="true" />
              {t("account.profile.upload")}
            </Button>
            <input
              {...getInputProps({ id: inputId })}
              className="sr-only"
              aria-label={ariaLabel}
              tabIndex={-1}
            />
          </div>

          {hasImage ? (
            <Button
              type="button"
              variant="destructive"
              size="icon-sm"
              onClick={handleRemoveImage}
              aria-label={t("account.profile.removeAvatar")}
            >
              <Trash2Icon aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  )
}
