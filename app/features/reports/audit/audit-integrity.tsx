// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 审计页工具条右侧的三件事：链完整性校验、导出（CSV / JSONL）、保留期。
 *
 * 单独成文件，audit-panel.tsx 只多挂一个组件；校验结果用对话框展示而不是塞进表格上方，
 * 断链时要给出的信息（原因、序号、记录 ID、期望 / 实际哈希）比一行横幅放得下的多。
 */
import { useState } from "react"
import { toast } from "sonner"
import {
  ArchiveIcon,
  DownloadIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
} from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { Alert, AlertDescription, AlertTitle } from "@/components/reui/alert"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { DateTimeText } from "@/features/shared/date-time"

import {
  downloadAuditExport,
  useAuditRetention,
  useUpdateAuditRetention,
  useVerifyAuditChain,
  type ChainVerifyResult,
} from "./api"

export function AuditIntegrityActions({
  filter,
  canEditRetention,
}: {
  filter: { type?: string; search?: string }
  canEditRetention: boolean
}) {
  const { t } = useLanguage()
  const verify = useVerifyAuditChain()
  const [result, setResult] = useState<ChainVerifyResult | null>(null)
  const [exporting, setExporting] = useState(false)
  const [retentionOpen, setRetentionOpen] = useState(false)
  const retention = useAuditRetention(true)

  const runVerify = (full: boolean) => {
    verify.mutate(
      { full },
      {
        onSuccess: (data) => setResult(data),
        onError: (error) => toast.error(t("audit.chain.failed"), { description: (error as Error).message }),
      }
    )
  }

  const runExport = async (format: "csv" | "jsonl") => {
    setExporting(true)
    try {
      await downloadAuditExport(format, filter)
    } catch (error) {
      toast.error(t("audit.export.failed"), { description: (error as Error).message })
    } finally {
      setExporting(false)
    }
  }

  const days = retention.data?.effectiveDays
  const retentionLabel =
    days === undefined ? null : days <= 0 ? t("audit.retention.forever") : t("audit.retention.label", String(days))

  return (
    <>
      {retentionLabel ? (
        <Button
          type="button"
          variant="ghost"
          className="text-muted-foreground"
          onClick={() => setRetentionOpen(true)}
        >
          <ArchiveIcon aria-hidden="true" />
          {retentionLabel}
        </Button>
      ) : null}

      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button type="button" variant="outline" disabled={verify.isPending}>
              <ShieldCheckIcon aria-hidden="true" />
              {verify.isPending ? t("audit.chain.verifying") : t("audit.chain.verify")}
            </Button>
          }
        />
        <DropdownMenuContent align="end" className="w-72">
          <DropdownMenuGroup>
            <DropdownMenuItem onClick={() => runVerify(false)}>{t("audit.chain.verifyRecent")}</DropdownMenuItem>
            <DropdownMenuItem onClick={() => runVerify(true)}>
              <span className="flex flex-col gap-0.5">
                <span>{t("audit.chain.verifyFull")}</span>
                <span className="text-xs text-muted-foreground">{t("audit.chain.verifyFullHint")}</span>
              </span>
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>

      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button type="button" variant="outline" disabled={exporting}>
              <DownloadIcon aria-hidden="true" />
              {t("audit.export.button")}
            </Button>
          }
        />
        <DropdownMenuContent align="end" className="w-72">
          <DropdownMenuGroup>
            <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
              {t("audit.export.hint")}
            </DropdownMenuLabel>
            <DropdownMenuItem onClick={() => void runExport("csv")}>{t("audit.export.csv")}</DropdownMenuItem>
            <DropdownMenuItem onClick={() => void runExport("jsonl")}>{t("audit.export.jsonl")}</DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>

      <VerifyResultDialog result={result} onClose={() => setResult(null)} />

      {retention.data ? (
        <RetentionDialog
          open={retentionOpen}
          onOpenChange={setRetentionOpen}
          current={retention.data.configuredDays ?? retention.data.effectiveDays}
          min={retention.data.minDays}
          max={retention.data.maxDays}
          editable={canEditRetention}
          floorDays={retention.data.floorDays}
          pendingFloor={retention.data.pendingFloor}
        />
      ) : null}
    </>
  )
}

function VerifyResultDialog({ result, onClose }: { result: ChainVerifyResult | null; onClose: () => void }) {
  const { t } = useLanguage()
  const brk = result?.break ?? null

  return (
    <Dialog open={result !== null} onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("audit.chain.title")}</DialogTitle>
          <DialogDescription>{t("audit.chain.desc")}</DialogDescription>
        </DialogHeader>

        {result && result.status === "OK" ? (
          <Alert variant="success">
            <ShieldCheckIcon aria-hidden="true" />
            <AlertTitle>{t("audit.chain.okTitle")}</AlertTitle>
            <AlertDescription>
              {result.checked > 0
                ? t("audit.chain.okDesc", String(result.checked), String(result.fromSeq), String(result.toSeq))
                : t("audit.chain.emptyDesc")}
            </AlertDescription>
          </Alert>
        ) : null}

        {result && result.status === "BACKFILLING" ? (
          <Alert variant="info">
            <ShieldCheckIcon aria-hidden="true" />
            <AlertTitle>{t("audit.chain.backfillingTitle")}</AlertTitle>
            <AlertDescription>
              {t(
                "audit.chain.backfillingDesc",
                String(result.backfill?.legacyDone ?? 0),
                String(result.backfill?.legacyCount ?? "-"),
                String(result.checked)
              )}
            </AlertDescription>
          </Alert>
        ) : null}

        {result && result.status === "CHANGED" ? (
          <Alert variant="warning">
            <ShieldAlertIcon aria-hidden="true" />
            <AlertTitle>{t("audit.chain.changedTitle")}</AlertTitle>
            <AlertDescription>{t("audit.chain.changedDesc")}</AlertDescription>
          </Alert>
        ) : null}

        {result && result.status === "UNSEALED" ? (
          <Alert variant="destructive">
            <ShieldAlertIcon aria-hidden="true" />
            <AlertTitle>{t("audit.chain.unsealedTitle")}</AlertTitle>
            <AlertDescription>{t("audit.chain.unsealedDesc")}</AlertDescription>
          </Alert>
        ) : null}

        {result ? (
          <p className="text-xs text-muted-foreground">
            {result.scope === "full" ? t("audit.chain.scopeFull") : t("audit.chain.scopeRecent")}
          </p>
        ) : null}

        {result && brk ? (
          <div className="flex flex-col gap-3">
            <Alert variant="destructive">
              <ShieldAlertIcon aria-hidden="true" />
              <AlertTitle>{t("audit.chain.brokenTitle", String(brk.seq))}</AlertTitle>
              <AlertDescription>{t("audit.chain.brokenDesc")}</AlertDescription>
            </Alert>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
              <dt className="text-muted-foreground">{t("audit.chain.reason")}</dt>
              <dd>{t(`audit.chain.reason.${brk.reason}`, brk.reason)}</dd>
              {brk.id ? (
                <>
                  <dt className="text-muted-foreground">{t("audit.chain.recordId")}</dt>
                  <dd className="font-mono text-xs break-all">{brk.id}</dd>
                </>
              ) : null}
              {brk.createdAt ? (
                <>
                  <dt className="text-muted-foreground">{t("audit.chain.recordTime")}</dt>
                  <dd>
                    <DateTimeText value={brk.createdAt} className="text-sm tabular-nums" />
                  </dd>
                </>
              ) : null}
              <dt className="text-muted-foreground">{t("audit.chain.expected")}</dt>
              <dd className="font-mono text-xs break-all">{brk.expected}</dd>
              <dt className="text-muted-foreground">{t("audit.chain.actual")}</dt>
              <dd className="font-mono text-xs break-all">{brk.actual}</dd>
            </dl>
          </div>
        ) : null}

        {result?.anchor ? (
          <p className="text-xs text-muted-foreground">
            {t("audit.chain.anchor", String(result.anchor.seq), result.anchor.cutoff.slice(0, 10))}
          </p>
        ) : null}
        {result ? (
          <p className="text-xs text-muted-foreground">
            {t("audit.chain.verifiedAt")}: <DateTimeText value={result.verifiedAt} className="text-xs tabular-nums" />
          </p>
        ) : null}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {t("common.close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function RetentionDialog({
  open,
  onOpenChange,
  current,
  min,
  max,
  editable,
  floorDays,
  pendingFloor,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  current: number
  min: number
  max: number
  editable: boolean
  /** 库内当前生效的清理下限（天），0 = 永久保留 */
  floorDays: number
  /** 挂起中的下限降低：30 天后才生效 */
  pendingFloor: { days: number; effectiveAt: string } | null
}) {
  const { t } = useLanguage()
  const update = useUpdateAuditRetention()
  const [value, setValue] = useState(String(current))
  const parsed = Number(value)
  const valid = Number.isInteger(parsed) && parsed >= min && parsed <= max
  // 低于当前生效下限 = 降低：库里要 30 天后才生效，期间仍按原值保留（永久下限时任何天数都算降低）
  const lowering = editable && valid && (floorDays === 0 || parsed < floorDays)
  const floorLabel = (days: number) => (days === 0 ? t("audit.retention.forever") : t("audit.retention.label", String(days)))

  const save = () => {
    update.mutate(parsed, {
      onSuccess: () => {
        toast.success(t("audit.retention.saved"))
        onOpenChange(false)
      },
      onError: (error) => toast.error((error as Error).message),
    })
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) setValue(String(current))
        onOpenChange(next)
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("audit.retention.title")}</DialogTitle>
          <DialogDescription>{t("audit.retention.desc")}</DialogDescription>
        </DialogHeader>
        <Field>
          <FieldLabel htmlFor="audit-retention-days">{t("audit.retention.days")}</FieldLabel>
          <Input
            id="audit-retention-days"
            type="number"
            inputMode="numeric"
            min={min}
            max={max}
            value={value}
            disabled={!editable}
            onChange={(event) => setValue(event.target.value)}
            aria-invalid={!valid}
          />
          <FieldDescription>
            {t("audit.retention.range", String(min), String(max))}
          </FieldDescription>
        </Field>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          <dt className="text-muted-foreground">{t("audit.retention.floor")}</dt>
          <dd>{floorLabel(floorDays)}</dd>
          {pendingFloor ? (
            <>
              <dt className="text-muted-foreground">{t("audit.retention.pendingFloor")}</dt>
              <dd className="flex flex-wrap items-center gap-1">
                {floorLabel(pendingFloor.days)}
                <span className="text-muted-foreground">
                  {t("audit.retention.pendingFrom")} <DateTimeText value={pendingFloor.effectiveAt} className="tabular-nums" />
                </span>
              </dd>
            </>
          ) : null}
        </dl>
        {lowering ? (
          <Alert variant="warning">
            <ShieldAlertIcon aria-hidden="true" />
            <AlertDescription>{t("audit.retention.lowerDelayed")}</AlertDescription>
          </Alert>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          {editable ? (
            <Button type="button" onClick={save} disabled={!valid || update.isPending}>
              {t("audit.retention.save")}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
