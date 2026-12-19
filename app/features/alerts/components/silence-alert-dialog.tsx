// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 告警详情「静默此类 N 小时」。范围两档：同指纹（同规则同实体，默认、最窄）/ 同规则（不论主机）。
 * 原因必填：静默意味着这段时间这类告警不建单、不通知，事后要能查到是谁、为什么。
 */

import { useState, type FormEvent } from "react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useLanguage } from "@/context/language-provider"
import { useSilenceFromAlert } from "@/features/automation/alert-policies/api"
import { SilenceDurationSelect } from "@/features/automation/alert-policies/silence-duration-select"

import type { Alert } from "../api"

export function SilenceAlertDialog({
  alert,
  open,
  onOpenChange,
  canManage,
}: {
  alert: Alert
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 「包括安全告警」只给 SOC_MANAGER / OPS_ADMIN；安全告警不勾的话后端会拒绝并说明原因 */
  canManage: boolean
}) {
  const { t } = useLanguage()
  const silence = useSilenceFromAlert()
  const [hours, setHours] = useState(4)
  const [scope, setScope] = useState<"fingerprint" | "rule">("fingerprint")
  const [includeSecurity, setIncludeSecurity] = useState(false)
  const [reason, setReason] = useState("")
  const [reasonError, setReasonError] = useState<string | undefined>()

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!reason.trim()) {
      setReasonError(t("alertPolicy.silence.reasonRequired"))
      return
    }
    silence.mutate(
      { alertId: alert.id, hours, scope, reason: reason.trim(), includeSecurity },
      {
        onSuccess: () => {
          toast.success(t("alertPolicy.silence.created"))
          setReason("")
          onOpenChange(false)
        },
        onError: (e) => toast.error(e instanceof Error ? e.message : String(e)),
      }
    )
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("alertPolicy.silence.fromAlertTitle")}</DialogTitle>
          <DialogDescription>{t("alertPolicy.silence.fromAlertDesc")}</DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} noValidate>
          <FieldGroup className="gap-4">
            <Field className="gap-1.5">
              <FieldLabel>{t("alertPolicy.silence.scope")}</FieldLabel>
              <ToggleGroup
                multiple={false}
                value={[scope]}
                variant="outline"
                onValueChange={(v) => {
                  if (v.length > 0) setScope(v[0] as "fingerprint" | "rule")
                }}
                aria-label={t("alertPolicy.silence.scope")}
              >
                <ToggleGroupItem value="fingerprint">{t("alertPolicy.silence.scopeFingerprint")}</ToggleGroupItem>
                <ToggleGroupItem value="rule" disabled={!alert.ruleName}>
                  {t("alertPolicy.silence.scopeRule")}
                </ToggleGroupItem>
              </ToggleGroup>
              <FieldDescription>
                {scope === "rule"
                  ? t("alertPolicy.silence.scopeRuleHint", alert.ruleName ?? "")
                  : t("alertPolicy.silence.scopeFingerprintHint")}
              </FieldDescription>
            </Field>
            <Field className="gap-1.5">
              <FieldLabel htmlFor="silence-alert-hours">{t("alertPolicy.silence.fieldDuration")}</FieldLabel>
              <SilenceDurationSelect id="silence-alert-hours" value={hours} onChange={setHours} />
            </Field>
            <Field className="gap-1.5">
              <FieldLabel htmlFor="silence-alert-reason">{t("alertPolicy.silence.fieldReason")}</FieldLabel>
              <Textarea
                id="silence-alert-reason"
                rows={2}
                maxLength={500}
                value={reason}
                aria-invalid={Boolean(reasonError)}
                onChange={(e) => {
                  setReason(e.target.value)
                  setReasonError(undefined)
                }}
              />
              <FieldError>{reasonError}</FieldError>
            </Field>
            <Field className="gap-1.5">
              <Field orientation="horizontal" className="items-center gap-2">
                <Checkbox
                  id="silence-alert-include-security"
                  checked={includeSecurity}
                  disabled={!canManage}
                  onCheckedChange={(checked) => setIncludeSecurity(checked === true)}
                />
                <FieldLabel htmlFor="silence-alert-include-security" className="font-normal">
                  {t("alertPolicy.includeSecurity")}
                </FieldLabel>
              </Field>
              <FieldDescription>
                {canManage ? t("alertPolicy.includeSecurityHint") : t("alertPolicy.includeSecurityManagerOnly")}
              </FieldDescription>
            </Field>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                {t("common.cancel")}
              </Button>
              <Button type="submit" disabled={silence.isPending}>
                {t("alertPolicy.silence.confirm")}
              </Button>
            </DialogFooter>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  )
}
