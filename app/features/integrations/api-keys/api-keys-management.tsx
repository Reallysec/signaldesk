// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `form-8`.
 * Source: https://reui.io/r/base-nova/form-8.json (components/api-keys-management.tsx)
 * Preview: https://reui.io/preview/base/form-8
 *
 * Structure, row order, class strings and control mix are the block's:
 * QuickCopyPanel -> SectionFrame of key rows -> dismissable security Alert,
 * plus the create / revoke dialogs. What changed:
 *
 *   - `"use client"` stripped; `IconPlaceholder` replaced by the lucide icons
 *     it named; the block's seed `INITIAL_API_KEYS` replaced by GET
 *     /api/api-keys through ./api.ts.
 *   - The block's own h2 page header is gone: the page header and tab bar
 *     live on the /integrations layout route. Its "{n} keys" counter and
 *     Create button moved into the SectionFrame header action slot.
 *   - Reveal / rotate handlers are gone (no plaintext, no rotate endpoint);
 *     rows get edit / revoke / delete instead. Revoke is POST /:id/revoke and
 *     keeps the row (status REVOKED); delete is DELETE with the template's
 *     DeleteConfirm (settings-dialogs.tsx).
 *   - After POST the plaintext is shown once in IssuedKeyDialog (old page).
 *   - 402 / 403 render the template's Alert instead of the list.
 *   - Toasts are the block's showApiToast composition, copy translated.
 *   - Named control-size standards: `size="sm"` -> default.
 */

import { useMemo, useState, type ReactNode } from "react"
import {
  AlertCircleIcon,
  BanIcon,
  CopyIcon,
  PlusIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
} from "lucide-react"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@/components/reui/alert"
import { HelpTip } from "@/features/shared/help-tip"
import {
  Frame,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@/components/reui/frame"
import { Button } from "@/components/ui/button"
import { TooltipProvider } from "@/components/ui/tooltip"
import { DeleteConfirm } from "@/features/settings/components/settings-dialogs"

import {
  useApiKeys,
  useCreateApiKey,
  useDeleteApiKey,
  useRevokeApiKey,
  useUpdateApiKey,
  type ApiKeyRecord,
  type ApiKeysResult,
} from "./api"
import { CreateKeyDialog, IssuedKeyDialog, RevokeKeyDialog } from "./api-key-dialogs"
import { ApiKeyRow } from "./api-key-row"
import { API_EXAMPLES, type ExampleValue } from "./data"
import { QuickCopyPanel } from "./quick-copy-panel"
import { copyText } from "@/lib/clipboard"

function ToastTitle({ icon, children }: { icon: ReactNode; children: string }) {
  return (
    <span className="flex items-center gap-2">
      {icon}
      <span className="min-w-0">{children}</span>
    </span>
  )
}

function ToastDescription({ children }: { children: string }) {
  return (
    <span className="grid grid-cols-[1rem_1fr] gap-2">
      <span aria-hidden="true" />
      <span>{children}</span>
    </span>
  )
}

type ToastKind = "success" | "warning" | "danger" | "info"

function getToastIcon(kind: ToastKind) {
  if (kind === "danger") {
    return <AlertCircleIcon className="text-destructive size-4 shrink-0" aria-hidden="true" />
  }
  if (kind === "warning") {
    return <BanIcon className="text-warning-foreground size-4 shrink-0" aria-hidden="true" />
  }
  if (kind === "info") {
    return <CopyIcon className="text-info-foreground size-4 shrink-0" aria-hidden="true" />
  }
  return <ShieldCheckIcon className="text-success size-4 shrink-0" aria-hidden="true" />
}

function showApiToast(title: string, description: string, kind: ToastKind = "success") {
  const options = {
    description: <ToastDescription>{description}</ToastDescription>,
    icon: null,
  }
  const toastTitle = <ToastTitle icon={getToastIcon(kind)}>{title}</ToastTitle>

  if (kind === "danger") {
    toast.error(toastTitle, options)
    return
  }
  if (kind === "info" || kind === "warning") {
    toast.message(toastTitle, options)
    return
  }
  toast.success(toastTitle, options)
}

function copyPreviewValue(value: string) {
  void copyText(value)
}

function SectionFrame({
  title,
  description,
  action,
  children,
}: {
  title: string
  description?: string
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <Frame stacked spacing="sm" className="w-full">
      <FrameHeader className="gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-col gap-0.5">
          <FrameTitle className="flex items-center gap-2">
            {title}
            {description ? <HelpTip label={title} text={description} /> : null}
          </FrameTitle>
        </div>
        <div className="flex shrink-0 items-center gap-2">{action}</div>
      </FrameHeader>
      <FramePanel className="p-0">{children}</FramePanel>
    </Frame>
  )
}

export function ApiKeysManagement({ initialData }: { initialData?: ApiKeysResult }) {
  const { t } = useLanguage()
  const { data, error } = useApiKeys(initialData)
  const create = useCreateApiKey()
  const update = useUpdateApiKey()
  const revoke = useRevokeApiKey()
  const remove = useDeleteApiKey()

  const [selectedExampleValue, setSelectedExampleValue] = useState<ExampleValue>("create-ticket")
  const [createOpen, setCreateOpen] = useState(false)
  const [editing, setEditing] = useState<ApiKeyRecord | null>(null)
  const [issuedKey, setIssuedKey] = useState<string | null>(null)
  const [revokeKey, setRevokeKey] = useState<ApiKeyRecord | null>(null)
  const [deleteKey, setDeleteKey] = useState<ApiKeyRecord | null>(null)
  const [securityAlertVisible, setSecurityAlertVisible] = useState(true)

  const apiKeys = useMemo(() => data?.items ?? [], [data])
  const scopes = data?.scopes ?? []
  const blocked =
    data?.forbidden ??
    (error ? (error instanceof Error ? error.message : t("apiKey.fetchError")) : null)

  const selectedExample =
    API_EXAMPLES.find((x) => x.value === selectedExampleValue) ?? API_EXAMPLES[0]

  function handleCopy(value: string, label: string) {
    copyPreviewValue(value)
    showApiToast(t("common.copied"), t("webhook.copied", label), "info")
  }

  function openCreate() {
    setEditing(null)
    setCreateOpen(true)
  }

  function openEdit(key: ApiKeyRecord) {
    setEditing(key)
    setCreateOpen(true)
  }

  function handleConfirmRevoke() {
    if (!revokeKey) return
    const target = revokeKey
    revoke.mutate(target.id, {
      onSuccess: () => {
        showApiToast(t("apiKey.revoked"), target.name, "danger")
        setRevokeKey(null)
      },
      onError: (err) => toast.error(err.message),
    })
  }

  function handleConfirmDelete() {
    if (!deleteKey) return
    remove.mutate(deleteKey.id, {
      onSuccess: () => {
        toast.success(t("common.deleted"))
        setDeleteKey(null)
      },
      onError: (err) => toast.error(err.message),
    })
  }

  if (blocked) {
    return (
      <Alert variant="warning">
        <ShieldAlertIcon aria-hidden="true" />
        <AlertTitle>{t("apiKey.title")}</AlertTitle>
        <AlertDescription>{blocked}</AlertDescription>
      </Alert>
    )
  }

  return (
    <TooltipProvider delay={180}>
      <div className="flex min-w-0 flex-col gap-5">
        <QuickCopyPanel
          selectedExample={selectedExample}
          onExampleChange={setSelectedExampleValue}
          onCopy={handleCopy}
        />

        <SectionFrame
          title={t("apiKey.listTitle")}
          action={
            <>
              <span className="text-muted-foreground text-sm">
                {t("apiKey.count", String(apiKeys.length))}
              </span>
              {/* template standard: 32px controls (block ships size="sm") */}
              <Button type="button" variant="outline" size="default" onClick={openCreate}>
                <PlusIcon data-icon="inline-start" aria-hidden="true" />
                {t("apiKey.create")}
              </Button>
            </>
          }
        >
          {apiKeys.length === 0 ? (
            <div className="flex flex-col items-center gap-1 py-10 text-center text-sm text-muted-foreground">
              <span>{t("apiKey.empty")}</span>
              <span className="text-xs">{t("apiKey.emptyHint")}</span>
            </div>
          ) : (
            apiKeys.map((key, index) => (
              <ApiKeyRow
                key={key.id}
                apiKey={key}
                showSeparator={index < apiKeys.length - 1}
                onEdit={openEdit}
                onRevoke={setRevokeKey}
                onDelete={setDeleteKey}
              />
            ))
          )}
        </SectionFrame>

        {securityAlertVisible ? (
          <Frame>
            <FramePanel className="overflow-hidden p-0!">
              <Alert variant="destructive" className="bg-destructive/5 border-0 shadow-none">
                <ShieldAlertIcon aria-hidden="true" />
                <AlertTitle>{t("apiKey.securityTitle")}</AlertTitle>
                <AlertAction>
                  <Button
                    type="button"
                    variant="destructive"
                    size="xs"
                    onClick={() => setSecurityAlertVisible(false)}
                  >
                    {t("apiKey.securityDismiss")}
                  </Button>
                </AlertAction>
                <AlertDescription>
                  {t("apiKey.securityDesc")}
                </AlertDescription>
              </Alert>
            </FramePanel>
          </Frame>
        ) : null}
      </div>

      <CreateKeyDialog
        open={createOpen}
        source={editing}
        scopes={scopes}
        onOpenChange={(open) => {
          setCreateOpen(open)
          if (!open) setEditing(null)
        }}
        onSave={async ({ id, ...input }) => {
          if (id) {
            await update.mutateAsync({ id, ...input })
            showApiToast(t("common.updated"), input.name)
            return
          }
          const issued = await create.mutateAsync(input)
          showApiToast(t("common.created"), input.name)
          if (issued?.plaintext) setIssuedKey(issued.plaintext)
        }}
      />
      <IssuedKeyDialog
        plaintext={issuedKey}
        onOpenChange={(open) => {
          if (!open) setIssuedKey(null)
        }}
        onCopy={handleCopy}
      />
      <RevokeKeyDialog
        apiKey={revokeKey}
        pending={revoke.isPending}
        onOpenChange={(open) => {
          if (!open) setRevokeKey(null)
        }}
        onConfirm={handleConfirmRevoke}
      />

      <DeleteConfirm
        name={deleteKey?.name ?? null}
        onOpenChange={(open) => {
          if (!open) setDeleteKey(null)
        }}
        onConfirm={handleConfirmDelete}
        pending={remove.isPending}
      />
    </TooltipProvider>
  )
}
