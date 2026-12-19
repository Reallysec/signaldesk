// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 关联工单面板：旧页 relations-section.tsx 的移植。列表（类型 + 目标单号 +
 * 标题 + 状态）、添加（搜索两个字符起 + 关系类型）、移除。
 */

import { useState } from "react"
import { Link } from "@tanstack/react-router"
import { LinkIcon, PlusIcon, SearchIcon, XIcon } from "lucide-react"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
import { Badge } from "@/components/reui/badge"
import { Button } from "@/components/ui/button"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

import {
  RELATION_TYPES,
  useAddRelation,
  useRemoveRelation,
  useTicketSearch,
  type RelationType,
  type Ticket,
  type TicketRelation,
} from "../../api"
import { TicketStatusBadge } from "../ticket-columns"
import { PanelEmpty, Section } from "./section"

export function RelationsPanel({
  ticketId,
  relations,
  hiddenCount = 0,
  frame,
}: {
  ticketId: string
  relations: TicketRelation[]
  /** 范围外的关联只有个数（服务端按查看人的可见范围过滤掉了） */
  hiddenCount?: number
  /** 详情页用：渲染成 Frame 卡片 */
  frame?: boolean
}) {
  const { t } = useLanguage()
  const addRelation = useAddRelation(ticketId)
  const removeRelation = useRemoveRelation(ticketId)

  const [adding, setAdding] = useState(false)
  const [search, setSearch] = useState("")
  const [relationType, setRelationType] = useState<RelationType>("RELATES_TO")
  const [picked, setPicked] = useState<Ticket | null>(null)
  const { data: hits = [] } = useTicketSearch(search, ticketId)

  function reset() {
    setAdding(false)
    setSearch("")
    setPicked(null)
    setRelationType("RELATES_TO")
  }

  function submit() {
    if (!picked) return
    addRelation.mutate(
      { targetTicketId: picked.id, relationType },
      {
        onSuccess: () => {
          toast.success(t("detail.relAdded"))
          reset()
        },
        onError: (e) => toast.error(e instanceof Error ? e.message : t("detail.relError")),
      }
    )
  }

  const action = (
    <Button type="button" size="default" variant="outline" onClick={() => (adding ? reset() : setAdding(true))}>
      <PlusIcon aria-hidden />
      {t("detail.relAdd")}
    </Button>
  )

  return (
    <Section frame={frame} label={`${t("detail.relatedTickets")} (${relations.length})`} action={action}>
      {adding ? (
        <div className="flex flex-col gap-2 rounded-lg border p-3">
          <div className="flex gap-2">
            <Select
              value={relationType}
              onValueChange={(next) => next && setRelationType(next as RelationType)}
            >
              <SelectTrigger className="w-32 shrink-0">
                <SelectValue>{t(`rel.${relationType}`)}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {RELATION_TYPES.map((type) => (
                  <SelectItem key={type} value={type}>
                    {t(`rel.${type}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <InputGroup className="flex-1">
              <InputGroupAddon align="inline-start">
                <SearchIcon aria-hidden />
              </InputGroupAddon>
              <InputGroupInput
                value={picked ? `${picked.ticketNumber} ${picked.title}` : search}
                placeholder={t("detail.relSearch")}
                onChange={(e) => {
                  setPicked(null)
                  setSearch(e.target.value)
                }}
              />
            </InputGroup>
          </div>
          {!picked && hits.length > 0 ? (
            <ul className="flex flex-col rounded-md border">
              {hits.map((hit) => (
                <li key={hit.id}>
                  <button
                    type="button"
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm transition-colors hover:bg-accent"
                    onClick={() => setPicked(hit)}
                  >
                    <span className="shrink-0 font-mono text-xs text-muted-foreground">
                      {hit.ticketNumber}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{hit.title}</span>
                    <TicketStatusBadge status={hit.status} t={t} />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={reset}>
              {t("detail.relCancel")}
            </Button>
            <Button type="button" disabled={!picked || addRelation.isPending} onClick={submit}>
              {t("detail.relCreate")}
            </Button>
          </div>
        </div>
      ) : null}

      {relations.length === 0 && hiddenCount === 0 ? (
        <PanelEmpty>{t("detail.relEmpty")}</PanelEmpty>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {relations.map((rel) => (
            <li key={rel.id} className="flex items-center gap-2 text-sm">
              <Badge variant="outline" className="shrink-0">
                <LinkIcon aria-hidden />
                {t(`rel.${rel.relationType}`)}
              </Badge>
              <Link
                to="/tickets/$ticketId"
                params={{ ticketId: rel.targetTicket.id }}
                className="min-w-0 flex-1 truncate hover:underline"
                title={rel.targetTicket.title}
              >
                <span className="font-mono text-xs text-muted-foreground">
                  {rel.targetTicket.ticketNumber}
                </span>{" "}
                {rel.targetTicket.title}
              </Link>
              <TicketStatusBadge status={rel.targetTicket.status} t={t} />
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="size-7 shrink-0"
                aria-label={t("common.delete")}
                disabled={removeRelation.isPending}
                onClick={() =>
                  removeRelation.mutate(rel.id, {
                    onSuccess: () => toast.success(t("detail.relRemoved")),
                    onError: (e) =>
                      toast.error(e instanceof Error ? e.message : t("detail.relError")),
                  })
                }
              >
                <XIcon aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}
      {hiddenCount > 0 ? (
        <p className="text-xs text-muted-foreground">{t("detail.relHidden", String(hiddenCount))}</p>
      ) : null}
    </Section>
  )
}
