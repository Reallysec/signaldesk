// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
// Source: https://reui.io/r/base-nova/app-shell-7.json - file `components/sidebar-news.tsx`
// Edits:
//   1. Relocated from src/components/blocks/app-shell-7/components/ to
//      src/features/app-shell/components/. The whole directory moved together,
//      so every relative import is the block's own and unchanged.
//   2. The card now opens an internal route instead of an external page. The
//      block did `window.open(href, "_blank")` on the card and rendered
//      `<a href target="_blank">` for "Read more", which was right for the
//      vendor changelog it shipped and wrong for the desk announcements that
//      replaced it: an in-app route must not open in a new tab. The card
//      navigates through the router, and "Read more" is a TanStack `Link`
//      carrying `search={true}` so the header's product switcher survives the
//      jump, exactly as every row in nav-main.tsx does.
//   3. The media block renders an `<img>` again, but pointed at artwork this
//      template ships itself: hand written SVG under public/news/, one file
//      per announcement, drawn on the tokens in src/styles.css. The block
//      hotlinked a photo from images.unsplash.com, which this template
//      forbids; an interim gradient wash behind the destination's sidebar
//      icon stood in until the artwork existed, and both the wash and the
//      icon are gone now that an opaque image covers the box. The `<img>` is
//      the block's own, restored character for character, `object-center`
//      and `draggable={false}` included, plus explicit `width`/`height` (the
//      artwork's real 640x360) so the browser reserves the box before the file
//      lands. Without them the media box collapsed until decode and the whole
//      stack — and the account card pinned under it — jumped on every load.
//      Only the prop it reads is renamed
//      from `image` to `artwork`. (That `draggable={false}` is load bearing:
//      the card is dismissed by a pointer drag, and the browser's native
//      image drag would otherwise start first and swallow it.) The wrapper,
//      its aspect ratio, its border and its radius are untouched, which is
//      what keeps the invisible spacer card the same height as a real one.
//   4. Dismissal keys off the article `id`, not its link. A card with no link
//      has no href to remember, and an index key would re-key the whole stack
//      on every dismissal.
//   Nothing else is changed: no className, no structure, no layout.
//   5. SignalDesk: the cards are site announcements (GET /api/announcements,
//      mapped in app-sidebar.tsx). An announcement has no artwork, so the
//      media box keeps its place and aspect and shows the level's icon in a
//      `TileIcon` (INFO / WARNING / CRITICAL, the same three icons the
//      announcements grid uses) centred where the picture was. Read more,
//      Dismiss and the caught-up line go through t().
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react"
import { Link, useNavigate } from "@tanstack/react-router"
import { InfoIcon, OctagonAlertIcon, TriangleAlertIcon } from "lucide-react"

import { cn } from "@/lib/utils"
import { useLanguage } from "@/context/language-provider"
import type { AnnouncementLevel } from "@/features/settings/announcements/api"

import { type NewsArticle } from "./data"

/** 同 settings/announcements/announcements-panel.tsx 的 LEVEL_ICON，配色跟徽章一致 */
const LEVEL_ICON: Record<AnnouncementLevel, { Icon: typeof InfoIcon; className: string }> = {
  INFO: { Icon: InfoIcon, className: "text-info" },
  WARNING: { Icon: TriangleAlertIcon, className: "text-warning" },
  CRITICAL: { Icon: OctagonAlertIcon, className: "text-destructive" },
}

// ── Constants ──

const OFFSET_FACTOR = 4
const SCALE_FACTOR = 0.03
const OPACITY_FACTOR = 0.1
const COMPLETED_DISPLAY_MS = 2700

// ── News Card ──

function NewsCard({
  title,
  summary,
  artwork,
  level,
  onDismiss,
  hideContent,
  to,
  active,
}: {
  title: string
  summary: string
  artwork?: string
  level?: AnnouncementLevel
  onDismiss?: () => void
  hideContent?: boolean
  to?: string
  active?: boolean
}) {
  const { t } = useLanguage()
  const navigate = useNavigate()
  const levelIcon = level ? LEVEL_ICON[level] : null
  const ref = useRef<HTMLDivElement>(null)
  const drag = useRef<{
    start: number
    delta: number
    startTime: number
    maxDelta: number
  }>({ start: 0, delta: 0, startTime: 0, maxDelta: 0 })
  const animation = useRef<Animation>(undefined)
  const [dragging, setDragging] = useState(false)

  const onDragMove = (e: globalThis.PointerEvent) => {
    if (!ref.current) return
    const dx = e.clientX - drag.current.start
    drag.current.delta = dx
    drag.current.maxDelta = Math.max(drag.current.maxDelta, Math.abs(dx))
    ref.current.style.setProperty("--dx", dx.toString())
  }

  const dismiss = () => {
    if (!ref.current) return
    const cardWidth = ref.current.getBoundingClientRect().width
    const translateX = Math.sign(drag.current.delta) * cardWidth

    animation.current = ref.current.animate(
      { opacity: 0, transform: `translateX(${translateX}px)` },
      { duration: 150, easing: "ease-in-out", fill: "forwards" }
    )
    animation.current.onfinish = () => onDismiss?.()
  }

  const stopDragging = (cancelled: boolean) => {
    unbindListeners()
    if (!ref.current) return
    setDragging(false)

    const dx = drag.current.delta
    if (Math.abs(dx) > ref.current.clientWidth / (cancelled ? 2 : 3)) {
      dismiss()
      return
    }

    animation.current = ref.current.animate(
      { transform: "translateX(0)" },
      { duration: 150, easing: "ease-in-out" }
    )
    animation.current.onfinish = () =>
      ref.current?.style.setProperty("--dx", "0")

    drag.current = { start: 0, delta: 0, startTime: 0, maxDelta: 0 }
  }

  const onDragEnd = () => stopDragging(false)
  const onDragCancel = () => stopDragging(true)

  const onPointerDown = (e: ReactPointerEvent) => {
    if (!active || !ref.current || animation.current?.playState === "running")
      return

    bindListeners()
    setDragging(true)
    drag.current.start = e.clientX
    // 事件自带的 timeStamp 与 click 的同一时基，免得在 render 可达的闭包里调 Date.now()
    drag.current.startTime = e.timeStamp
    drag.current.delta = 0
    ref.current.style.setProperty("--w", ref.current.clientWidth.toString())
  }

  const onClick = (e: ReactMouseEvent) => {
    if (!ref.current || !to) return
    if (
      drag.current.maxDelta < ref.current.clientWidth / 10 &&
      (!drag.current.startTime || e.timeStamp - drag.current.startTime < 250)
    ) {
      // In-app route, so it navigates in place. `search: true` keeps the
      // header's product switcher on the destination.
      void navigate({ to, search: true })
    }
  }

  const bindListeners = () => {
    document.addEventListener("pointermove", onDragMove)
    document.addEventListener("pointerup", onDragEnd)
    document.addEventListener("pointercancel", onDragCancel)
  }

  const unbindListeners = () => {
    document.removeEventListener("pointermove", onDragMove)
    document.removeEventListener("pointerup", onDragEnd)
    document.removeEventListener("pointercancel", onDragCancel)
  }

  return (
    <div
      ref={ref}
      className={cn(
        "relative cursor-grab border border-border bg-card p-3 text-[0.8125rem] shadow-xs select-none",
        "rounded-lg",
        "translate-x-[calc(var(--dx)*1px)] rotate-[calc(var(--dx)*0.05deg)] opacity-[calc(1-max(var(--dx),-1*var(--dx))/var(--w)/2)]",
        "transition-shadow data-[dragging=true]:cursor-grabbing data-[dragging=true]:shadow-md"
      )}
      style={{ "--dx": 0, "--w": 1 } as CSSProperties}
      data-dragging={dragging}
      onPointerDown={onPointerDown}
      onClick={onClick}
    >
      <div className={cn(hideContent && "invisible")}>
        <div className="flex flex-col gap-1">
          {/* 公告没有配图：级别图标挪到标题前，下面那块 16:9 占位框不再渲染
              （用户 2026-09-13：灰框里一个图标看着像坏图）。有 artwork 的卡照旧。 */}
          <span className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
            {!artwork && levelIcon ? (
              <levelIcon.Icon className={cn("size-4 shrink-0", levelIcon.className)} aria-hidden="true" />
            ) : null}
            <span className="line-clamp-1">{title}</span>
          </span>
          <p className="line-clamp-2 h-10 leading-5 text-muted-foreground">
            {summary}
          </p>
        </div>
        {artwork ? (
          <div
            className={cn(
              "relative mt-3 aspect-video w-full shrink-0 overflow-hidden border border-border/40 bg-muted",
              "rounded-md"
            )}
          >
            <img
              src={artwork}
              alt=""
              width={640}
              height={360}
              className="size-full object-cover object-center"
              draggable={false}
            />
          </div>
        ) : null}
        <div
          className={cn(
            "grid grid-rows-[0fr] overflow-hidden opacity-0 transition-[grid-template-rows,opacity] duration-200",
            "sm:group-has-[*[data-dragging=true]]:grid-rows-[1fr] sm:group-has-[*[data-dragging=true]]:opacity-100",
            "sm:group-hover:group-data-[active=true]:grid-rows-[1fr] sm:group-hover:group-data-[active=true]:opacity-100",
            "has-focus-visible:grid-rows-[1fr] has-focus-visible:opacity-100"
          )}
        >
          <div className="min-h-0">
            <div className="flex items-center justify-between pt-3 text-xs">
              {/* The block wrote `href={href ?? "#"}`, so a card with no link
                  still rendered "Read more" pointing at nothing — the one dead
                  link left in the app. A card without a link now renders no
                  link, and the Dismiss button keeps its place on the right. */}
              {to ? (
                <Link
                  to={to}
                  search={true}
                  onClick={(e) => e.stopPropagation()}
                  className="font-medium text-muted-foreground transition-colors duration-75 hover:text-foreground"
                >
                  {t("common.viewDetails")}
                </Link>
              ) : (
                <span />
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  dismiss()
                }}
                className="text-muted-foreground transition-colors duration-75 hover:text-foreground"
              >
                {t("common.close")}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

// ── Sidebar News ──

export function SidebarNews({ articles }: { articles: NewsArticle[] }) {
  const { t } = useLanguage()
  const [dismissedIds, setDismissedIds] = useState<string[]>([])
  const cards = articles.filter(({ id }) => !dismissedIds.includes(id))
  const cardCount = cards.length
  const [showCompleted, setShowCompleted] = useState(cardCount > 0)

  useEffect(() => {
    let timeout: ReturnType<typeof setTimeout> | undefined
    if (cardCount === 0) {
      timeout = setTimeout(() => setShowCompleted(false), COMPLETED_DISPLAY_MS)
    }
    return () => clearTimeout(timeout)
  }, [cardCount])

  if (!cards.length && !showCompleted) return null

  return (
    <div
      // `px-2`, not the block's `px-3`. Measured against the sidebar's left
      // edge: this wrapper sits inside `SidebarContent`, which already applies
      // `px-2` (8px), so `px-3` landed the news card at 20px. The user card
      // below it lives in `SidebarFooter` — outside `SidebarContent`, so its
      // own `px-4` puts it at 16px. Two cards in one column, 4px apart.
      // 8px here + SidebarContent's 8px = the same 16px. Design decision,
      // 2026-08-19.
      className="group px-2 in-data-[state=collapsed]:hidden"
      data-active={cardCount !== 0}
    >
      <div className="relative size-full">
        {cards.toReversed().map(({ id, to, title, summary, artwork, level }, idx) => (
          <div
            key={id}
            className={cn(
              "absolute top-0 left-0 size-full scale-(--scale) transition-[opacity,transform] duration-200",
              cardCount - idx > 3
                ? [
                    "opacity-0 sm:group-hover:translate-y-(--y) sm:group-hover:opacity-(--opacity)",
                    "sm:group-has-[*[data-dragging=true]]:translate-y-(--y) sm:group-has-[*[data-dragging=true]]:opacity-(--opacity)",
                  ]
                : "translate-y-(--y) opacity-(--opacity)"
            )}
            style={
              {
                "--y": `-${(cardCount - (idx + 1)) * OFFSET_FACTOR}%`,
                "--scale": 1 - (cardCount - (idx + 1)) * SCALE_FACTOR,
                "--opacity":
                  cardCount - (idx + 1) >= 6
                    ? 0
                    : 1 - (cardCount - (idx + 1)) * OPACITY_FACTOR,
              } as CSSProperties
            }
            aria-hidden={idx !== cardCount - 1}
            {...(idx !== cardCount - 1 ? { inert: true } : {})}
          >
            <NewsCard
              title={title}
              summary={summary}
              artwork={artwork}
              level={level}
              to={to}
              hideContent={cardCount - idx > 2}
              active={idx === cardCount - 1}
              onDismiss={() =>
                setDismissedIds([id, ...dismissedIds.slice(0, 50)])
              }
            />
          </div>
        ))}

        {/* Invisible spacer to hold layout height */}
        <div className="pointer-events-none invisible" aria-hidden="true">
          <NewsCard title="Title" summary="Description" />
        </div>

        {/* All-caught-up state */}
        {showCompleted && !cardCount && (
          <div className="absolute inset-0 flex size-full flex-col items-center justify-end gap-3 pb-4">
            <span className="text-xs font-medium text-muted-foreground">
              {t("nav.newsCaughtUp")}
            </span>
          </div>
        )}
      </div>
    </div>
  )
}
