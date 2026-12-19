// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `solution-ai-ops-2`.
 * Source: https://reui.io/r/base-nova/solution-ai-ops-2.json (components/provider-settings.tsx)
 * Preview: https://reui.io/preview/base/solution-ai-ops-2
 *
 * Structure, row order, class strings and control mix are the block's. What
 * changed:
 *
 *   - `"use client"` stripped; `IconPlaceholder` replaced by the lucide icons
 *     it named; the block's seed `data.tsx` replaced by GET /api/configs/ai.
 *   - Card header: the block's route Select, Export and Save are gone (there is
 *     no route dimension and every row action saves itself). Test All stays
 *     and runs POST /:id/test on every row that has a key; the second
 *     ButtonGroup now holds the create button, since the page header lives on
 *     the /settings layout route.
 *   - KPI cards: "Ready providers" became enabled / total configs; "Guarded
 *     fallbacks" became the default config (name, provider, last test). Their
 *     surface is the template's KPI card (dashboard ticket-metric-cards:
 *     Frame dense + big number + Separator + two description lines), not the
 *     block's `FramePanel p-3.5!` widget. Design decision.
 *   - Row: the priority menu became a "set default" button (the backend has no
 *     priority); Switch drives PATCH status; the row menu is edit / test /
 *     set default / enable-disable / delete. A row without an API key shows
 *     Connect, which opens the edit sheet, instead of the block's dialog.
 *   - Named control-size standards: `size="sm"` -> default, `icon-xs` -> icon,
 *     Badge sm -> default.
 *   - Delete confirm is the AlertDialog the ticket drawer's DeleteConfirm uses.
 */

import { useCallback, useMemo, useState, type ReactNode } from "react"
import {
  ActivityIcon,
  CheckIcon,
  EllipsisVerticalIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  PlugZapIcon,
  PlusIcon,
  RotateCcwIcon,
  ShieldAlertIcon,
  StarIcon,
  Trash2Icon,
} from "lucide-react"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
import { Alert, AlertDescription, AlertTitle } from "@/components/reui/alert"
import { Badge, type BadgeProps } from "@/components/reui/badge"
import {
  Frame,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@/components/reui/frame"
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
import { ButtonGroup } from "@/components/ui/button-group"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item"
import { Separator } from "@/components/ui/separator"
import { Switch } from "@/components/ui/switch"
import { formatDateTime, useDateLocale } from "@/features/shared/date-time"

import {
  useAiConfigs,
  useDeleteAiConfig,
  useSaveAiConfig,
  useTestAiConfig,
  type AiConfig,
  type AiConfigsResult,
  type AiTestResponse,
} from "./api"
import { AiConfigSheet } from "./ai-config-sheet"
import { providerLabel } from "./data"

/** 行的状态徽章：缺 Key 优先，其次上次测试失败，再看启停 */
type RowStatus = "active" | "inactive" | "degraded" | "missing_key"

function rowStatus(config: AiConfig): RowStatus {
  if (!config.auth?.apiKey) return "missing_key"
  if (config.status !== "ACTIVE") return "inactive"
  if (config.lastTestResult && config.lastTestResult.success === false) return "degraded"
  return "active"
}

// template standard: status badges are `*-outline` (the block ships `*-light`)
const STATUS_META: Record<RowStatus, { key: string; variant: BadgeProps["variant"] }> = {
  active: { key: "common.enabled", variant: "success-outline" },
  inactive: { key: "common.disabled", variant: "outline" },
  degraded: { key: "ai.statusTestFailed", variant: "warning-outline" },
  missing_key: { key: "ai.statusMissingKey", variant: "destructive-outline" },
}

function StatusBadge({ status }: { status: RowStatus }) {
  const { t } = useLanguage()
  const meta = STATUS_META[status]
  return (
    <Badge size="default" variant={meta.variant}>
      {t(meta.key)}
    </Badge>
  )
}

function ProviderLogo({ children }: { children: ReactNode }) {
  return (
    <Item className="bg-muted/60 border-background flex size-10 shrink-0 content-center items-center justify-center border-2 p-0 shadow-[0_1px_3px_0_rgba(0,0,0,0.14)] dark:border">
      <ItemMedia variant="icon" className="size-auto">
        {children}
      </ItemMedia>
    </Item>
  )
}

/** 服务商没有品牌图标，用名字首字母顶住 block 的 logo 位 */
function ProviderMark({ provider }: { provider: string }) {
  return (
    <span className="text-xs font-semibold uppercase text-muted-foreground">
      {provider.slice(0, 2)}
    </span>
  )
}

function ProviderActionsMenu({
  config,
  onDelete,
  onEdit,
  onSetDefault,
  onTest,
  onToggle,
}: {
  config: AiConfig
  onDelete: (config: AiConfig) => void
  onEdit: (config: AiConfig) => void
  onSetDefault: (config: AiConfig) => void
  onTest: (config: AiConfig) => void
  onToggle: (config: AiConfig, enabled: boolean) => void
}) {
  const { t } = useLanguage()
  const isPaused = config.status !== "ACTIVE"
  const needsKey = !config.auth?.apiKey

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label={`${config.name} ${t("common.actions")}`}
            // template standard: 32px controls (block ships icon-xs)
            size="icon"
            type="button"
            variant="outline"
          >
            <EllipsisVerticalIcon className="size-4" aria-hidden="true" />
          </Button>
        }
      />
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuItem onClick={() => onEdit(config)}>
          <PencilIcon />
          {t("common.edit")}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={needsKey} onClick={() => onTest(config)}>
          <RotateCcwIcon />
          {t("ai.test")}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={config.isDefault} onClick={() => onSetDefault(config)}>
          <StarIcon />
          {t("ai.setDefault")}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {needsKey ? (
          <DropdownMenuItem onClick={() => onEdit(config)}>
            <PlugZapIcon />
            {t("ai.connectKey")}
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem onClick={() => onToggle(config, isPaused)}>
            {isPaused ? <PlayIcon /> : <PauseIcon />}
            {isPaused ? t("common.enable") : t("common.disable")}
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onClick={() => onDelete(config)}>
          <Trash2Icon />
          {t("common.delete")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function ProviderRow({
  config,
  onDelete,
  onEdit,
  onSetDefault,
  onTest,
  onToggle,
  testing,
}: {
  config: AiConfig
  onDelete: (config: AiConfig) => void
  onEdit: (config: AiConfig) => void
  onSetDefault: (config: AiConfig) => void
  onTest: (config: AiConfig) => void
  onToggle: (config: AiConfig, enabled: boolean) => void
  testing: boolean
}) {
  const { t, language } = useLanguage()
  const dateLocale = useDateLocale()
  const status = rowStatus(config)
  const needsKey = status === "missing_key"
  const isConnected = config.status === "ACTIVE"

  // 副行：打码的 Key 占 block 的 mono id 位，其后是服务商与描述；
  // 第二行是旧页的统计（请求次数 / Tokens / 上次测试），有才显示
  const stats = [
    config.totalRequestsMade > 0 ? t("ai.statsRequests", String(config.totalRequestsMade)) : null,
    config.totalRequestsMade > 0 ? t("ai.statsTokens", String(config.totalTokensUsed)) : null,
    config.lastTestedAt ? t("ai.lastTested", formatDateTime(config.lastTestedAt, dateLocale)) : null,
  ].filter(Boolean)

  return (
    <Item>
      <ItemMedia variant="icon">
        <ProviderLogo>
          <ProviderMark provider={config.provider} />
        </ProviderLogo>
      </ItemMedia>
      <ItemContent className="min-w-0 gap-1">
        <ItemTitle className="min-w-0 gap-2">
          <span className="min-w-0 truncate">{config.name}</span>
          <StatusBadge status={status} />
          {config.isDefault ? (
            <Badge size="default" variant="primary-outline">
              {t("ai.default")}
            </Badge>
          ) : null}
          <Badge className="hidden sm:inline-flex" size="default" variant="outline">
            {config.modelParams?.model}
          </Badge>
        </ItemTitle>
        <ItemDescription className="min-w-0">
          <span className="block max-w-full truncate">
            <span className="font-mono text-[13px]">
              {config.auth?.apiKey || t("ai.noKey")}
            </span>
            <span aria-hidden="true"> / </span>
            <span>{providerLabel(config.provider, language)}</span>
            {config.endpoint?.baseUrl || config.description ? (
              <>
                <span aria-hidden="true"> / </span>
                <span>{config.endpoint?.baseUrl || config.description}</span>
              </>
            ) : null}
          </span>
          {stats.length > 0 ? (
            <span className="block max-w-full truncate">{stats.join(" / ")}</span>
          ) : null}
        </ItemDescription>
      </ItemContent>
      <ItemActions className="basis-full justify-end gap-2 pt-2 sm:basis-auto sm:self-center sm:pt-0">
        {/* template standard: 32px controls (block ships size="sm") */}
        <Button
          className="hidden md:inline-flex"
          disabled={needsKey || testing}
          onClick={() => onTest(config)}
          size="default"
          type="button"
          variant="outline"
        >
          <RotateCcwIcon data-icon="inline-start" aria-hidden="true" />
          {testing ? t("ai.testing") : t("ai.test")}
        </Button>
        <Button
          aria-label={`${t("ai.setDefault")} ${config.name}`}
          disabled={config.isDefault}
          onClick={() => onSetDefault(config)}
          size="default"
          type="button"
          variant="outline"
        >
          <StarIcon data-icon="inline-start" aria-hidden="true" />
          {config.isDefault ? t("ai.default") : t("ai.setDefault")}
        </Button>
        {needsKey ? (
          <Button
            onClick={() => onEdit(config)}
            size="default"
            type="button"
            variant="outline"
          >
            <PlugZapIcon data-icon="inline-start" aria-hidden="true" />
            {t("ai.connect")}
          </Button>
        ) : (
          <Switch
            aria-label={`${isConnected ? t("common.disable") : t("common.enable")} ${config.name}`}
            checked={isConnected}
            onCheckedChange={(enabled: boolean) => onToggle(config, enabled)}
          />
        )}
        <ProviderActionsMenu
          config={config}
          onDelete={onDelete}
          onEdit={onEdit}
          onSetDefault={onSetDefault}
          onTest={onTest}
          onToggle={onToggle}
        />
      </ItemActions>
    </Item>
  )
}

/** 仪表盘 KPI 卡的同一套骨架（ticket-metric-cards.tsx），两张 */
interface WidgetCard {
  title: string
  icon: ReactNode
  badge: { variant: BadgeProps["variant"]; icon: ReactNode; text: string }
  valueBold: string
  valueFaint?: string
  description: string
  detailLabel: string
  detailValue: string
}

function ProviderWidgetCard({ card }: { card: WidgetCard }) {
  return (
    <Frame dense className="h-full min-w-0">
      <FrameHeader className="flex-row flex-wrap items-center justify-between gap-3 pb-[calc(var(--frame-panel-header-py)+2px)]">
        <FrameTitle className="text-sm font-medium text-foreground/70">
          {card.title}
        </FrameTitle>
        <div className="[&_svg]:size-4 [&_svg]:text-muted-foreground">{card.icon}</div>
      </FrameHeader>
      <FramePanel className="flex flex-1 flex-col gap-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="min-w-0 truncate text-2xl font-medium tracking-tight text-foreground">
            {card.valueBold}
            {card.valueFaint ? (
              <span className="font-medium text-muted-foreground/40">{card.valueFaint}</span>
            ) : null}
          </span>
          <Badge variant={card.badge.variant}>
            {card.badge.icon}
            <span>{card.badge.text}</span>
          </Badge>
        </div>
        <Separator />
        <div className="space-y-1">
          <div className="text-xs text-muted-foreground">{card.description}</div>
          <div className="text-xs text-muted-foreground">
            {card.detailLabel}:{" "}
            <span className="font-medium text-foreground">{card.detailValue}</span>
          </div>
        </div>
      </FramePanel>
    </Frame>
  )
}

function ProviderWidgetGrid({ cards }: { cards: WidgetCard[] }) {
  return (
    <div className="grid auto-rows-fr items-stretch gap-6 @2xl:grid-cols-2">
      {cards.map((card) => (
        <ProviderWidgetCard key={card.title} card={card} />
      ))}
    </div>
  )
}

export function ProviderSettings({
  initialConfigs,
}: {
  initialConfigs?: AiConfigsResult
}) {
  const { t, language } = useLanguage()
  const { data, error } = useAiConfigs(initialConfigs)
  const save = useSaveAiConfig()
  const remove = useDeleteAiConfig()
  const test = useTestAiConfig()

  const [sheetOpen, setSheetOpen] = useState(false)
  const [editing, setEditing] = useState<AiConfig | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<AiConfig | null>(null)
  const [testingId, setTestingId] = useState<string | null>(null)

  const configs = useMemo(() => data?.items ?? [], [data])
  const blocked =
    data?.forbidden ??
    (error ? (error instanceof Error ? error.message : t("ai.fetchError")) : null)

  const enabledCount = configs.filter((c) => c.status === "ACTIVE").length
  const missingKeyCount = configs.filter((c) => !c.auth?.apiKey).length
  const defaultConfig = configs.find((c) => c.isDefault) ?? null

  const cards: WidgetCard[] = [
    {
      title: t("ai.kpiReady"),
      icon: <ActivityIcon aria-hidden="true" />,
      badge:
        missingKeyCount > 0
          ? {
              variant: "warning-light",
              icon: <ShieldAlertIcon aria-hidden="true" />,
              text: t("ai.kpiMissingKey", String(missingKeyCount)),
            }
          : {
              variant: "success-light",
              icon: <CheckIcon aria-hidden="true" />,
              text: t("ai.kpiAllKeyed"),
            },
      valueBold: String(enabledCount),
      valueFaint: ` / ${configs.length}`,
      description: t("ai.kpiReadyDesc"),
      detailLabel: t("common.disabled"),
      detailValue: String(configs.length - enabledCount),
    },
    {
      title: t("ai.kpiDefault"),
      icon: <StarIcon aria-hidden="true" />,
      badge: !defaultConfig?.lastTestResult
        ? {
            variant: "outline",
            icon: null,
            text: t("ai.untested"),
          }
        : defaultConfig.lastTestResult.success
          ? {
              variant: "success-light",
              icon: <CheckIcon aria-hidden="true" />,
              text: t("ai.testPassed"),
            }
          : {
              variant: "destructive-light",
              icon: <ShieldAlertIcon aria-hidden="true" />,
              text: t("ai.statusTestFailed"),
            },
      valueBold: defaultConfig ? defaultConfig.name : t("common.none"),
      description: defaultConfig
        ? `${providerLabel(defaultConfig.provider, language)} / ${defaultConfig.modelParams?.model ?? ""}`
        : t("ai.kpiNoDefault"),
      detailLabel: t("ai.kpiRequests"),
      detailValue: String(defaultConfig?.totalRequestsMade ?? 0),
    },
  ]

  const handleEdit = useCallback((config: AiConfig | null) => {
    setEditing(config)
    setSheetOpen(true)
  }, [])

  const handleToggle = useCallback(
    (config: AiConfig, enabled: boolean) => {
      save.mutate(
        { id: config.id, status: enabled ? "ACTIVE" : "INACTIVE" },
        {
          onSuccess: () =>
            toast.info(
              enabled
                ? t("ai.enabledToast", config.name)
                : t("ai.disabledToast", config.name)
            ),
          onError: (err) => toast.error(err.message),
        }
      )
    },
    [save, t]
  )

  const handleSetDefault = useCallback(
    (config: AiConfig) => {
      save.mutate(
        { id: config.id, isDefault: true },
        {
          onSuccess: () => toast.success(t("ai.setDefaultToast", config.name)),
          onError: (err) => toast.error(err.message),
        }
      )
    },
    [save, t]
  )

  const handleTest = useCallback(
    (config: AiConfig) => {
      if (!config.auth?.apiKey) {
        toast.error(t("ai.testNeedsKey", config.name))
        return
      }
      setTestingId(config.id)
      test.mutate(config.id, {
        onSuccess: (result: AiTestResponse | null) =>
          toast.success(t("ai.testSuccess"), {
            description: result
              ? `${result.model} (${result.duration}, ${result.tokensUsed} tokens)`
              : undefined,
          }),
        onError: (err) => toast.error(t("ai.testFailed"), { description: err.message }),
        onSettled: () => setTestingId(null),
      })
    },
    [test, t]
  )

  /** 逐个串行测，避免一下子打满服务商的速率限制；缺 Key 的跳过 */
  const handleTestAll = useCallback(async () => {
    const targets = configs.filter((c) => c.auth?.apiKey)
    if (targets.length === 0) {
      toast.error(t("ai.testAllEmpty"))
      return
    }
    setTestingId("*")
    let passed = 0
    for (const config of targets) {
      try {
        await test.mutateAsync(config.id)
        passed += 1
      } catch {
        // 失败的结果已经写进 lastTestResult，行上的徽章会标出来
      }
    }
    setTestingId(null)
    const summary = t("ai.testAllDone", String(passed), String(targets.length))
    if (passed === targets.length) toast.success(summary)
    else toast.warning(summary)
  }, [configs, test, t])

  const handleDelete = () => {
    if (!deleteTarget) return
    remove.mutate(deleteTarget.id, {
      onSuccess: () => {
        toast.success(t("common.deleted"))
        setDeleteTarget(null)
      },
      onError: (err) => toast.error(err.message),
    })
  }

  if (blocked) {
    return (
      <Alert variant="warning">
        <ShieldAlertIcon aria-hidden="true" />
        <AlertTitle>{t("ai.sectionTitle")}</AlertTitle>
        <AlertDescription>{blocked}</AlertDescription>
      </Alert>
    )
  }

  return (
    <>
      <div className="flex w-full flex-col gap-3">
        <Frame className="text-foreground w-full">
          <FramePanel className="flex flex-col items-start gap-3 p-3.5! sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 space-y-px">
              <FrameTitle className="flex items-center gap-2">
                {t("ai.sectionTitle")}
              </FrameTitle>
            </div>
            <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto sm:justify-end">
              <ButtonGroup>
                {/* template standard: 32px controls (block ships size="sm") */}
                <Button
                  disabled={testingId !== null || configs.length === 0}
                  onClick={handleTestAll}
                  size="default"
                  type="button"
                  variant="outline"
                >
                  <RotateCcwIcon data-icon="inline-start" aria-hidden="true" />
                  {testingId === "*" ? t("ai.testing") : t("ai.testAll")}
                </Button>
              </ButtonGroup>
              <ButtonGroup>
                <Button onClick={() => handleEdit(null)} size="default" type="button">
                  <PlusIcon data-icon="inline-start" aria-hidden="true" />
                  {t("ai.create")}
                </Button>
              </ButtonGroup>
            </div>
          </FramePanel>
        </Frame>

        <ProviderWidgetGrid cards={cards} />

        <Frame stacked className="text-foreground w-full">
          {configs.length === 0 ? (
            <FramePanel className="flex flex-col items-center gap-1 py-10 text-center text-sm text-muted-foreground">
              <span>{t("ai.empty")}</span>
              <span className="text-xs">{t("ai.emptyHint")}</span>
            </FramePanel>
          ) : (
            configs.map((config) => (
              <FramePanel key={config.id} className="p-0!">
                <ProviderRow
                  config={config}
                  onDelete={setDeleteTarget}
                  onEdit={handleEdit}
                  onSetDefault={handleSetDefault}
                  onTest={handleTest}
                  onToggle={handleToggle}
                  testing={testingId === config.id || testingId === "*"}
                />
              </FramePanel>
            ))
          )}
        </Frame>
      </div>

      <AiConfigSheet
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        source={editing}
        onSave={async (input) => {
          await save.mutateAsync(input)
          toast.success(input.id ? t("common.updated") : t("common.created"))
        }}
      />

      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(next) => {
          if (!next) setDeleteTarget(null)
        }}
      >
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("common.deleteTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget ? t("common.deleteConfirmName", deleteTarget.name) : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={remove.isPending}
              onClick={handleDelete}
            >
              {t("common.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
