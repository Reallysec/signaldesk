// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported verbatim from the sibling template `reui-template-lucent`
 * (`src/features/shared/app-shell/top-progress-bar.tsx`). The two templates run
 * the same router on the same shell shape, so a second implementation would be
 * two things to keep in step. Only the mount path differs: Pulse keeps shell
 * parts in `features/app-shell/components/`.
 *
 * Two adaptations, both measured here:
 *   - Timings are reui-template-3's (400 / 350 / 350), not Lucent's
 *     (150 / 180 / 200). A warm route in this app resolves in tens of
 *     milliseconds, so at Lucent's lengths the bar closed before it was wide
 *     enough to see and read as not appearing at all.
 *   - The ramp starts at HEAD_START rather than 0, so the line exists on the
 *     very first frame of a navigation instead of growing out of nothing.
 *
 * The bar reports NAVIGATIONS ONLY. It deliberately does not fire on a full
 * page load, and that is measured, not assumed: an earlier revision ran a
 * once-per-document pass on mount, because reui-template-3 (a Next.js app with
 * a client-rendered first paint) does. Here it is pure cost. TanStack Start
 * server-renders the page, so on a refresh the shell and the route are already
 * on screen when this mounts — the bar then animates for ~1.0s (mount 1665ms →
 * unmount 2631ms) reporting a load that finished before it started. Captured
 * over CDP on 2026-08-19: the cold-load pass was 14 of the 22 painted frames on
 * `/` and 14 of 20 on `/contacts`, and deleting it took `/` to 8 and
 * `/contacts` to 6 with the remaining content frames byte-identical in count
 * and percentage. It was the single largest contributor to the owner's report
 * that the app "shakes" on refresh. Router-event navigations, which is what the
 * bar is for, are unaffected: they contribute zero frames to a refresh.
 *
 * Lucent's own provenance, kept because it explains every decision below:
 * ported from the `roster` template's `src/app/layouts/top-progress-bar.tsx`, which is
 * in turn reui.io's own `apps/web/components/top-progress-bar.tsx`.
 *
 * The CURVE and the three-stage CLOSE are carried over unchanged, down to the millisecond. What is
 * adapted is where the two signals come from, and that is the whole of the TanStack Router port.
 *
 * Roster is a Vite SPA on React Router, which reports neither end of a navigation usefully, so it
 * synthesises both:
 *   - START came from a capturing document click listener, because React Router has no "a
 *     navigation began" signal until the chunk is already being fetched.
 *   - A second START came from a `RouteLoading` component mounted as the outlet's Suspense
 *     fallback, because a cold load (fresh tab, refresh, shared link) involves no click at all and
 *     `useLocation()` is already at its final value.
 *
 * Neither is needed here, and both would be worse than what the router already announces. The two
 * signals are router EVENTS, which keeps roster's architecture exactly: two edges feeding a state
 * machine, not a value sampled during render.
 *
 *   - START is `onBeforeNavigate`, emitted in the first batch of `load()` before a single byte of
 *     the next route's chunk has been requested. That is the instant the click listener was
 *     reaching for, and because `load()` is also what `router.history` is subscribed to, it covers
 *     the navigations a click listener cannot see: `useNavigate()` from the notifications popover
 *     and the dashboard's flag table, and the browser's own back and forward buttons.
 *   - DONE is `onResolved`, emitted once loading AND the React transition have both finished, so it
 *     means the requested page is on screen rather than merely fetched.
 *   - There is no cold-load case to report. This is a TanStack Start app: the first paint is server
 *     rendered, so the HTML arrives with the shell and the page already in it. Roster's blank first
 *     load, and therefore its `RouteLoading` half, simply does not exist here.
 *
 * EVENTS rather than `useRouterState({ select: (s) => s.status })`, which is the obvious first
 * attempt and is subtly wrong: `status` is written inside `startTransition`, so when a navigation
 * resolves inside a single task React collapses "pending" and "idle" into one render and the bar
 * never learns a navigation happened. Measured here on a warm route in dev, that is most of them.
 * An event cannot be batched away.
 *
 * The bar reports that a navigation is happening, not that every byte has landed, which is the
 * right promise for a 2px line.
 */
import { useCallback, useEffect, useRef, useState } from "react"

import { useRouter } from "@tanstack/react-router"

/**
 * reui.io's timings are 1100 / 90 / 400 / 350 / 350. The two that describe the CURVE are kept; the
 * three that describe the CLOSE are shorter here, for roster's reason.
 *
 * That site navigates over the network, so a route reliably takes long enough that a 400ms floor
 * plus a 700ms close is hidden inside the wait. Here a route chunk is a Vite split point
 * (`?tsr-split=component`) and a warm one lands in tens of milliseconds, so those numbers would
 * leave the bar sitting at 90% and then crawling to full for over a second after the page is
 * already up, reading as though it were still waiting for something.
 *
 * 150 / 180 / 200 keeps the same three-stage shape at about half the length.
 */
const HEAD_START = 12 // % the bar starts at, so it is visible on the first frame
const TAU_MS = 1100 // ramp time-constant: lower = reaches CAP faster
const CAP = 90 // ramp asymptote (%) while waiting for the route
const MIN_VISIBLE_MS = 400 // minimum on-screen time before finishing
const FILL_MS = 350 // smooth glide to 100%
const FADE_MS = 350 // gentle fade after the fill
const SAFETY_MS = 12_000 // force-finish if a navigation never lands

type Phase = "idle" | "loading" | "filling" | "fading"

export function TopProgressBar() {
  // `useRouter`, not `useRouterState`: this component subscribes to router EVENTS and never reads
  // router state during render, so it re-renders only for its own animation.
  const router = useRouter()

  const [phase, setPhase] = useState<Phase>("idle")
  const [progress, setProgress] = useState(0)

  // Imperative mirrors, so the callbacks below can read live values without being rebuilt on every
  // render and re-running the effect that drives them.
  const phaseRef = useRef<Phase>("idle")
  const startedAtRef = useRef(0)
  const rafRef = useRef<number | null>(null)
  const timersRef = useRef<number[]>([])

  const applyPhase = useCallback((next: Phase) => {
    phaseRef.current = next
    setPhase(next)
  }, [])

  const cancelRaf = useCallback(() => {
    if (rafRef.current != null) {
      window.cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
  }, [])

  const clearTimers = useCallback(() => {
    timersRef.current.forEach((id) => window.clearTimeout(id))
    timersRef.current = []
  }, [])

  const later = useCallback((fn: () => void, ms: number) => {
    timersRef.current.push(window.setTimeout(fn, ms))
  }, [])

  /**
   * Continuous optimistic ramp toward CAP: `CAP * (1 - e^(-t/TAU))`. Per-frame, so it moves quickly
   * at first and eases as it approaches ~90% with no hard stop or stutter, and it never visually
   * completes before the route actually lands.
   */
  const tick = useCallback(() => {
    // 循环体放在内部函数里自引用，外层 useCallback 不引用自己（react-compiler 会报 TDZ）
    const frame = () => {
      const elapsed = performance.now() - startedAtRef.current
      setProgress(
        HEAD_START + (CAP - HEAD_START) * (1 - Math.exp(-elapsed / TAU_MS))
      )
      rafRef.current = window.requestAnimationFrame(frame)
    }
    frame()
  }, [])

  // Glide to 100%, then fade out. Called once the route has committed AND the minimum-visible
  // threshold has elapsed.
  const finish = useCallback(() => {
    cancelRaf()
    applyPhase("filling")
    setProgress(100)
    later(() => {
      applyPhase("fading")
      later(() => {
        applyPhase("idle")
        setProgress(0)
      }, FADE_MS)
    }, FILL_MS)
  }, [applyPhase, cancelRaf, later])

  const done = useCallback(() => {
    if (phaseRef.current !== "loading") return
    clearTimers() // drop the safety timeout
    // Even when the page arrives quickly, hold the bar on screen for a beat so it reads as a smooth,
    // intentional finish rather than a flash. The ramp keeps moving during the wait.
    const elapsed = performance.now() - startedAtRef.current
    later(finish, Math.max(0, MIN_VISIBLE_MS - elapsed))
  }, [clearTimers, finish, later])

  const start = useCallback(() => {
    if (phaseRef.current === "loading") return
    cancelRaf()
    clearTimers()
    startedAtRef.current = performance.now()
    applyPhase("loading")
    setProgress(HEAD_START)
    rafRef.current = window.requestAnimationFrame(tick)
    later(done, SAFETY_MS)
  }, [applyPhase, cancelRaf, clearTimers, done, later, tick])

  useEffect(() => {
    const stopListeningForStart = router.subscribe(
      "onBeforeNavigate",
      (event) => {
        /**
         * `pathChanged` is the router's own `fromLocation.pathname !== toLocation.pathname`, and
         * gating on it is what keeps the bar honest.
         *
         * A search-param write on the SAME route is not a page load: no chunk is fetched, no loader
         * runs, and the page never leaves the screen, so there is nothing for a progress bar to
         * report. This app pushes grid filters, sort and page through `navigate({ to: "." })` from
         * the deployments grid, the service catalog and the host fleet, so without this test the bar
         * would flash on every keystroke in a filter field.
         *
         * That is not a softening of roster's rule, it is roster's rule applied to an app that keeps
         * list state in the URL. Roster's click listener skipped any target that does not "trigger a
         * page load" too; it simply never needed this case, because its grids hold filters in React
         * state rather than in the address bar.
         *
         * A hover does not reach here either: `defaultPreload: "intent"` goes through
         * `preloadRoute`, and only `load()` emits this event.
         */
        if (event.pathChanged) start()
      }
    )

    // Emitted once loading and the React transition have both finished, so the page the user asked
    // for is the one on screen. It fires for search-only navigations as well, where `done()` finds
    // the bar idle and returns without doing anything.
    const stopListeningForDone = router.subscribe("onResolved", () => done())

    return () => {
      stopListeningForStart()
      stopListeningForDone()
    }
  }, [router, start, done])

  useEffect(() => {
    return () => {
      cancelRaf()
      clearTimers()
    }
  }, [cancelRaf, clearTimers])

  // `idle` renders nothing, which is also what the server renders: `phase` only ever leaves `idle`
  // from an effect, and effects do not run during SSR. So the markup hydrates identically.
  if (phase === "idle") return null

  // The ramp is already smooth per-frame (rAF), so `loading` uses a 0s width transition to track the
  // curve exactly. Keeping `width` as the transitioned property (rather than `none`) guarantees the
  // handoff into the eased fill animates instead of snapping. Filling and fading own the eased
  // close.
  const barStyle: React.CSSProperties =
    phase === "loading"
      ? { width: `${progress}%`, opacity: 1, transition: "width 0s" }
      : phase === "filling"
        ? {
            width: "100%",
            opacity: 1,
            transition: `width ${FILL_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`,
          }
        : {
            width: "100%",
            opacity: 0,
            transition: `opacity ${FADE_MS}ms ease-out`,
          }

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-x-0 top-0 z-100 h-0.5"
    >
      {/* reui.io paints this `bg-site-primary`, that site's own brand token, a near-black.
          `--site-primary` does not exist in an app built from the registry, and `--primary` is the
          token that plays its role: a near-black in light, a near-white in dark, so the line reads
          against the navbar in both. The navbar below it is `z-20` and the sidebar `z-10`, so
          `z-100` puts the bar above all of the app's chrome. */}
      <div
        className="h-full origin-left bg-primary will-change-[width,opacity]"
        style={barStyle}
      />
    </div>
  )
}
