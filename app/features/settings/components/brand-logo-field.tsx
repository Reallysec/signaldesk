// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 通用设置页第一行：左上角 logo。默认是产品标 + 产品名（ProductLogo），
 * OPS_ADMIN 可上传替换（POST /api/tenants/current/logo，每租户一份）或恢复默认。
 * 上传后 router.invalidate() 让 /_app 重拉 /me，顶栏 Logo 组件立刻换图。
 */

import { useRef, useState, type ChangeEvent } from "react"
import { getRouteApi, useRouter } from "@tanstack/react-router"
import { toast } from "sonner"
import { RotateCcwIcon, UploadIcon } from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { Button } from "@/components/ui/button"
import { apiFetch } from "@/lib/api"
import { BrandLogo, ProductLogo } from "@/features/app-shell/components/logo"
import { SettingField } from "./setting-field"

const appRoute = getRouteApi("/_app")

export function BrandLogoField() {
  const { t } = useLanguage()
  const router = useRouter()
  const { user } = appRoute.useLoaderData()
  const inputRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const canManage = user?.role === "OPS_ADMIN"
  const custom = Boolean(user?.tenantLogo)

  const run = async (request: () => Promise<Response>, okText: string) => {
    setBusy(true)
    try {
      const res = await request()
      const parsed = await res.json().catch(() => null)
      if (!res.ok) throw new Error(parsed?.error?.message || parsed?.message || res.statusText)
      await router.invalidate()
      toast.success(okText)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const onPick = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ""
    if (!file) return
    const form = new FormData()
    form.append("file", file)
    void run(
      () => apiFetch("/api/tenants/current/logo", { method: "POST", body: form }),
      t("settings.general.logoUpdated")
    )
  }

  return (
    <SettingField
      title={t("settings.general.logo")}
      description={t("settings.general.logoHint")}
      contentClassName="@md/field-group:w-[22rem]"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex h-9 items-center rounded-md border border-border bg-background px-3">
          {user?.tenantLogo ? (
            <BrandLogo src={user.tenantLogo} className="h-6" />
          ) : (
            <ProductLogo markClassName="h-6" />
          )}
        </div>
        {canManage ? (
          <div className="flex shrink-0 gap-2">
            {custom ? (
              <Button
                variant="ghost"
                size="default"
                disabled={busy}
                onClick={() =>
                  void run(
                    () => apiFetch("/api/tenants/current/logo", { method: "DELETE" }),
                    t("settings.general.logoReset")
                  )
                }
              >
                <RotateCcwIcon aria-hidden="true" />
                {t("settings.general.logoUseDefault")}
              </Button>
            ) : null}
            <Button
              variant="outline"
              size="default"
              disabled={busy}
              onClick={() => inputRef.current?.click()}
            >
              <UploadIcon aria-hidden="true" />
              {t("settings.general.logoUpload")}
            </Button>
            <input
              ref={inputRef}
              type="file"
              accept="image/svg+xml,image/png,image/jpeg,image/webp,image/gif"
              className="hidden"
              onChange={onPick}
            />
          </div>
        ) : null}
      </div>
    </SettingField>
  )
}
