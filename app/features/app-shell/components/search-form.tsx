// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
// Source: https://reui.io/r/base-nova/app-shell-7.json - file `components/search-form.tsx`
// Edits:
//   1. Relocated from src/components/blocks/app-shell-7/components/ to
//      src/features/app-shell/components/. The whole directory moved together,
//      so every relative import is the block's own and unchanged.
//   2. The dialog gets a result list under the block's input: tickets and
//      knowledge articles from useGlobalSearch (GET /api/tickets?search=,
//      GET /api/knowledge?search=), plus sidebar pages whose label matches.
//      Rows are `Item` from @/components/ui/item rendered as router Links;
//      ArrowUp / ArrowDown / Enter move and pick, Esc is the Dialog's own.
//      Button, placeholder, title and description go through t(). The
//      sidebar button, the Dialog shell, the input and every className the
//      block shipped are unchanged.
import { useWorkspacePrefs } from "@/features/account/workspace-prefs"
import {
  useEffect,
  useId,
  useMemo,
  useState,
  type ComponentProps,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react"
import { Link, getRouteApi, useNavigate } from "@tanstack/react-router"

import { useLanguage } from "@/context/language-provider"
import { Badge } from "@/components/reui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Item, ItemContent, ItemMedia, ItemTitle } from "@/components/ui/item"
import { Kbd } from "@/components/ui/kbd"
import { SidebarGroup, SidebarGroupContent } from "@/components/ui/sidebar"
import { TICKET_STATUS_BADGE_VARIANT } from "@/features/tickets/components/ticket-columns"
import type { TicketStatus } from "@/features/tickets/api"
import { cn } from "@/lib/utils"
import { useGlobalSearch } from "../api"
import { NAV_MAIN, filterNav } from "./data"
import { ArrowRightIcon, BookOpenIcon, SearchIcon, TicketIcon } from "lucide-react"

/** 三组结果摊平成一列，键盘上下走的是这一列的下标 */
interface SearchRow {
  key: string
  group: "tickets" | "articles" | "pages"
  to: string
  params?: Record<string, string>
  search?: Record<string, string>
  title: string
  code?: string
  status?: string
}

/** 输入停 200ms 再打接口，跟旧页 command-menu 一样不每个字符都查 */
function useDebounced(value: string, delay: number) {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay)
    return () => clearTimeout(timer)
  }, [value, delay])
  return debounced
}

const appRoute = getRouteApi("/_app")

export function SearchForm({ ...props }: ComponentProps<"form">) {
  const { t } = useLanguage()
  const navigate = useNavigate()
  const { user } = appRoute.useLoaderData()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const [activeIndex, setActiveIndex] = useState(0)
  const searchInputId = useId()
  const debounced = useDebounced(query, 200)
  const { data, isFetching } = useGlobalSearch(debounced)

  const { keyboardShortcuts } = useWorkspacePrefs()
  useEffect(() => {
    // 个人设置里关掉快捷键就不挂监听；搜索框本身照常点开
    if (!keyboardShortcuts) return
    function onKeyDown(event: KeyboardEvent) {
      if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault()
        setOpen(true)
      }
    }

    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [keyboardShortcuts])

  // 关掉再开是一次新搜索：在关闭事件里重置，不在 effect 里 setState
  const changeOpen = (next: boolean) => {
    setOpen(next)
    if (!next) {
      setQuery("")
      setActiveIndex(0)
    }
  }

  const rows = useMemo<SearchRow[]>(() => {
    const q = query.trim().toLowerCase()
    if (q.length < 2) return []
    const out: SearchRow[] = []
    for (const tk of data?.tickets ?? []) {
      out.push({
        key: `ticket-${tk.id}`,
        group: "tickets",
        to: "/tickets/$ticketId",
        params: { ticketId: tk.id },
        title: tk.title,
        code: tk.ticketNumber,
        status: tk.status,
      })
    }
    for (const a of data?.articles ?? []) {
      out.push({
        key: `kb-${a.id}`,
        group: "articles",
        to: "/knowledge-base",
        search: { article: a.id },
        title: a.title,
      })
    }
    // 页面组：侧栏 NAV_MAIN 的一级项与子项，按翻译后的标签匹配
    for (const item of filterNav(NAV_MAIN, user?.role)) {
      const label = item.labelKey ? t(item.labelKey) : item.label
      const targets = item.children
        ? item.children.map((c) => ({
            id: c.id,
            to: c.to,
            title: `${label} / ${c.labelKey ? t(c.labelKey) : c.label}`,
          }))
        : [{ id: item.id, to: item.to, title: label }]
      for (const target of targets) {
        if (target.title.toLowerCase().includes(q)) {
          out.push({ key: `page-${target.id}`, group: "pages", to: target.to, title: target.title })
        }
      }
    }
    return out
  }, [data, query, t, user?.role])

  const go = (row: SearchRow) => {
    changeOpen(false)
    void navigate({ to: row.to, params: row.params, search: row.search } as never)
  }

  const onInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (rows.length === 0) return
    if (event.key === "ArrowDown") {
      event.preventDefault()
      setActiveIndex((i) => (i + 1) % rows.length)
    } else if (event.key === "ArrowUp") {
      event.preventDefault()
      setActiveIndex((i) => (i - 1 + rows.length) % rows.length)
    } else if (event.key === "Enter") {
      event.preventDefault()
      go(rows[Math.min(activeIndex, rows.length - 1)])
    }
  }

  const groupLabel: Record<SearchRow["group"], string> = {
    tickets: t("nav.tickets"),
    articles: t("nav.knowledge"),
    pages: t("search.pages"),
  }
  const showEmpty =
    query.trim().length >= 2 && !isFetching && debounced === query && rows.length === 0

  return (
    <form noValidate {...props}>
      {/* Sidebar */}
      <SidebarGroup className="p-0">
        <SidebarGroupContent className="relative">
          <Button
            id="search"
            type="button"
            variant="outline"
            className="h-8 w-full justify-start pl-7 font-normal transition-[width] duration-200 ease-linear hover:bg-background in-data-[state=collapsed]:w-8! in-data-[state=collapsed]:pl-4! in-data-[state=collapsed]:text-transparent"
            onClick={() => setOpen(true)}
          >
            {t("common.search")}...
          </Button>
          <SearchIcon
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 opacity-50 select-none"
          />
          <Kbd className="absolute top-1/2 right-2 -translate-y-1/2 in-data-[state=collapsed]:hidden">
            ⌘K
          </Kbd>
        </SidebarGroupContent>
      </SidebarGroup>

      <Dialog open={open} onOpenChange={changeOpen}>
        <DialogHeader className="sr-only">
          <DialogTitle>{t("common.search")}</DialogTitle>
          <DialogDescription>{t("search.placeholder")}</DialogDescription>
        </DialogHeader>
        <DialogContent className="max-w-md px-4 py-2 **:data-[slot=dialog-close]:top-1/2 **:data-[slot=dialog-close]:right-3 **:data-[slot=dialog-close]:-translate-y-1/2 **:data-[slot=dialog-close]:opacity-60">
          <div className="relative flex items-center gap-3">
            <SearchIcon
              aria-hidden="true"
              className="pointer-events-none size-4 opacity-60 select-none"
            />
            <Input
              id={searchInputId}
              className="h-10 border-none p-0 shadow-none outline-none focus-visible:ring-0"
              autoFocus
              placeholder={t("search.placeholder")}
              aria-label={t("common.search")}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value)
                setActiveIndex(0)
              }}
              onKeyDown={onInputKeyDown}
            />
          </div>

          {/* 结果列表：三组各一行小标题，行是 Item 渲染成 Link，选中行高亮 */}
          {(rows.length > 0 || showEmpty) && (
            <div className="-mx-2 max-h-80 overflow-y-auto border-t pt-2 pb-1">
              {showEmpty && (
                <p className="px-2 py-6 text-center text-sm text-muted-foreground">
                  {t("search.noResults")}
                </p>
              )}
              {(["tickets", "articles", "pages"] as const).map((group) => {
                const groupRows = rows.filter((row) => row.group === group)
                if (groupRows.length === 0) return null
                return (
                  <div key={group}>
                    <p className="px-2 py-1 text-xs text-muted-foreground">
                      {groupLabel[group]}
                    </p>
                    {groupRows.map((row) => {
                      const index = rows.indexOf(row)
                      return (
                        <Item
                          key={row.key}
                          size="xs"
                          render={
                            <Link
                              to={row.to}
                              params={row.params}
                              search={row.search}
                              onClick={() => changeOpen(false)}
                            />
                          }
                          onMouseEnter={() => setActiveIndex(index)}
                          className={cn(
                            "cursor-pointer rounded-md",
                            index === activeIndex && "bg-accent"
                          )}
                        >
                          <ItemMedia variant="icon" className="text-muted-foreground">
                            {row.group === "tickets" ? (
                              <TicketIcon />
                            ) : row.group === "articles" ? (
                              <BookOpenIcon />
                            ) : (
                              <ArrowRightIcon />
                            )}
                          </ItemMedia>
                          <ItemContent className="flex-row items-center gap-2">
                            {row.code && (
                              <span className="shrink-0 font-mono text-xs text-muted-foreground">
                                {row.code}
                              </span>
                            )}
                            <ItemTitle className="min-w-0 truncate font-normal">
                              {row.title}
                            </ItemTitle>
                            {row.status && (
                              <Badge
                                variant={
                                  TICKET_STATUS_BADGE_VARIANT[row.status as TicketStatus] ??
                                  "outline"
                                }
                                className="ms-auto shrink-0"
                              >
                                {t(`status.${row.status}`, row.status)}
                              </Badge>
                            )}
                          </ItemContent>
                        </Item>
                      )
                    })}
                  </div>
                )
              })}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </form>
  )
}
