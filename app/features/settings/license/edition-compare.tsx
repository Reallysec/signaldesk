// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 版本对比 —— ReUI compare-2 的行结构（左：图标格 + 功能名；右：每档一格，打勾 /
 * 减号 / 一个短值），外壳按全站惯例换成 Frame，与 EAC 的许可页同一个做法。原区块是
 * 「我们 vs 手搓」两列、中间一根祖母绿面板；这里是社区版 / 企业版两档，底色落在**当前版本**那一列
 * （试用落在企业版列），用主题色的浅底，不另起一套品牌色。
 *
 * 不标价：价格随地区和渠道变，写进界面迟早和官网对不上。行取自 EDITIONS.md，
 * 只列付费档之间有差别的项，社区版全有的能力归成第一行「核心能力」。
 */

import type { ReactNode } from "react"
import {
  BotIcon,
  Building2Icon,
  CalendarClockIcon,
  CheckIcon,
  CircleMinusIcon,
  KeyRoundIcon,
  LayersIcon,
  ServerIcon,
  ShieldCheckIcon,
  ShuffleIcon,
  UserCogIcon,
  UsersIcon,
  WorkflowIcon,
  type LucideIcon,
} from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { Badge } from "@/components/reui/badge"
import { Frame, FrameDescription, FrameHeader, FramePanel, FrameTitle } from "@/components/reui/frame"
import { IconTile } from "@/components/reui/icon-tile"
import { cn } from "@/lib/utils"

import type { LicenseEdition } from "./api"

const TIERS = ["COMMUNITY", "ENTERPRISE"] as const
type Tier = (typeof TIERS)[number]

/** 每格：true 打勾、false 减号、字符串直接显示 */
type Cell = boolean | string

interface Row {
  id: string
  icon: LucideIcon
  label: string
  cells: Record<Tier, Cell>
}

const GRID = "grid grid-cols-[minmax(0,1fr)_repeat(2,minmax(5.5rem,22%))]"

function Mark({ cell, yes, no }: { cell: Cell; yes: string; no: string }) {
  if (typeof cell === "string") return <span className="text-center text-sm font-medium tabular-nums">{cell}</span>
  return cell ? (
    <span className="flex h-7 items-center text-primary [&_svg]:size-4.5">
      <span className="sr-only">{yes}</span>
      <CheckIcon strokeWidth={2.5} aria-hidden="true" />
    </span>
  ) : (
    <span className="flex h-7 items-center text-foreground/20 [&_svg]:size-3.5">
      <span className="sr-only">{no}</span>
      <CircleMinusIcon aria-hidden="true" />
    </span>
  )
}

export function EditionCompare({ edition }: { edition: LicenseEdition | null | undefined }) {
  const { t } = useLanguage()
  const current: Tier | null = edition === "TRIAL" ? "ENTERPRISE" : (edition ?? null)
  const f = (key: string) => t(`edition.name.${key}`)

  const all = { COMMUNITY: true, ENTERPRISE: true }
  const ent = { COMMUNITY: false, ENTERPRISE: true }
  const rows: Row[] = [
    { id: "base", icon: LayersIcon, label: t("compare.base"), cells: all },
    {
      id: "users",
      icon: UsersIcon,
      label: t("compare.users"),
      cells: { COMMUNITY: t("compare.unlimited"), ENTERPRISE: t("compare.asLicensed") },
    },
    { id: "triage", icon: BotIcon, label: f("ai_triage"), cells: ent },
    { id: "guardrail", icon: ShieldCheckIcon, label: f("ai_guardrail"), cells: ent },
    { id: "assignment", icon: ShuffleIcon, label: f("auto_assignment"), cells: ent },
    { id: "automation", icon: WorkflowIcon, label: f("automation_rules"), cells: ent },
    { id: "reports", icon: CalendarClockIcon, label: f("reports_scheduled"), cells: ent },
    { id: "sso", icon: KeyRoundIcon, label: f("sso"), cells: ent },
    { id: "scim", icon: UserCogIcon, label: f("scim"), cells: ent },
    { id: "tenant", icon: Building2Icon, label: f("multi_tenant"), cells: ent },
    { id: "ha", icon: ServerIcon, label: f("high_availability"), cells: ent },
  ]
  const col = (tier: Tier) => TIERS.indexOf(tier) + 2

  return (
    <Frame id="editions" dense spacing="sm" className="flex w-full min-w-0 scroll-mt-4 flex-col">
      <FrameHeader className="gap-1">
        <FrameTitle>{t("compare.title")}</FrameTitle>
        <FrameDescription>{t("compare.desc")}</FrameDescription>
      </FrameHeader>
      <FramePanel className="bg-card px-5 py-4 shadow-none!">
        <div className={cn(GRID, "pb-2")}>
          <p className="text-sm font-medium text-muted-foreground">{t("compare.feature")}</p>
          {TIERS.map((tier) => (
            <div key={tier} className="flex flex-col items-center gap-1 text-center">
              <p className={cn("text-sm font-medium", tier === current ? "text-foreground" : "text-muted-foreground")}>
                {t(`settings.license.editionLabel.${tier}`)}
              </p>
              {tier === current ? (
                <Badge size="sm" variant="primary-light">
                  {edition === "TRIAL" ? t("compare.trialing") : t("compare.current")}
                </Badge>
              ) : null}
            </div>
          ))}
        </div>

        <div className={cn("relative isolate", GRID)}>
          {/* 当前版本那一列的底色：出流，行照常排进格子里 */}
          {current ? (
            <div
              aria-hidden="true"
              className="absolute inset-0 -z-10 rounded-lg bg-primary/5 ring-1 ring-primary/15"
              style={{ gridColumn: `${col(current)} / ${col(current) + 1}`, gridRow: `1 / ${rows.length + 1}` }}
            />
          ) : null}
          {rows.map((row, i) => (
            <RowCells key={row.id} row={row} first={i === 0} yes={t("compare.included")} no={t("compare.notIncluded")} />
          ))}
        </div>
      </FramePanel>
    </Frame>
  )
}

function RowCells({ row, first, yes, no }: { row: Row; first: boolean; yes: string; no: string }): ReactNode {
  const edge = cn("py-3", !first && "-mt-px border-t")
  const Icon = row.icon
  return (
    <>
      <div className={cn("flex min-w-0 items-center gap-2.5 pr-2", edge)}>
        <IconTile
          variant="frame"
          className="border-0 bg-primary/5 [--icon-tile-icon-size:--spacing(3.5)] [--icon-tile-size:--spacing(7)]"
        >
          <Icon aria-hidden="true" />
        </IconTile>
        <p className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{row.label}</p>
      </div>
      {TIERS.map((tier) => (
        <div key={tier} className={cn("flex items-center justify-center", edge)}>
          <Mark cell={row.cells[tier]} yes={yes} no={no} />
        </div>
      ))}
    </>
  )
}
