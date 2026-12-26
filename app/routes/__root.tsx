// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { BRAND_NAME } from "@/lib/brand"
import { HeadContent, Scripts, createRootRoute } from "@tanstack/react-router"
import { ThemeProvider } from "next-themes"

import { Toaster } from "@/components/ui/sonner"
import {
  LanguageProvider,
  resolveLanguage,
} from "@/context/language-provider"
import { GeneralError, NotFoundError } from "@/features/errors"
import { DISPLAY_TIMEZONE } from "@/features/shared/date-time"
import { validateScopeSearch } from "@/features/shared/scope"
import { QueryProvider } from "@/lib/query-client"
// Plain side-effect import, NOT `?url`. With `?url` Vite hands back the
// stylesheet's hashed path and it gets inlined into the SERVER bundle as a
// <link href>. On Vercel the SSR pass resolved that to a different hash than
// the client pass emitted — the deployment shipped styles-5H5O6wA1.css while
// the served HTML asked for styles-BYv1St_u.css, one 404, whole site unstyled.
// It never reproduced locally, where both passes agreed. Importing for effect
// lets Vite inject the stylesheet from the client manifest instead, so the two
// can no longer disagree. Verified on production 2026-08-19.
import "../styles.css"
import interLatinWoff2 from "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url"

export const Route = createRootRoute({
  /**
   * The product filter is declared HERE, at the root, not on `/_app`.
   *
   * TanStack only lets a route read a search param an ancestor has validated,
   * and it only lets you WRITE one through a route-agnostic `useNavigate()`
   * if every possible target accepts it. The switcher lives in the shell and
   * fires from whatever page you are on, so the root is the only ancestor
   * every one of those pages shares.
   */
  validateSearch: validateScopeSearch,
  /**
   * 语言在这里定一次，服务端与客户端各读各的来源但得到同一个值。
   * 详见 context/language-provider.tsx 里 resolveLanguage 的注释。
   */
  loader: () => ({ language: resolveLanguage() }),
  // 兜整棵树：路由匹配不上走 404，任何未捕获的渲染异常走 500。
  // _app 有自己的 errorComponent 处理「后端连不上」，那层先接，接不住才落到这里。
  notFoundComponent: NotFoundError,
  errorComponent: GeneralError,
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: BRAND_NAME },
      {
        name: "description",
        content: `${BRAND_NAME} - 告警驱动的安全运营工单平台 / alert-driven SOC ticketing`,
      },
    ],
    links: [
      // 产品标（public/brand/signaldesk-mark.svg，设计源 design/logo/signaldesk.pen）。
      // 不是租户可替换的那枚：左上角 logo 归租户（BrandLogo），标签页图标认产品。
      // 自带深蓝底，浏览器深浅色标签栏下都立得住，不需要两套。
      { rel: "icon", type: "image/svg+xml", href: "/brand/signaldesk-mark.svg" },
      // The latin face is on every first paint, so it loads alongside the CSS
      // instead of being discovered inside it. latin-ext still lazy-loads. The
      // `?url` import is build-hashed, so this never points at a stale file.
      {
        rel: "preload",
        as: "font",
        type: "font/woff2",
        crossOrigin: "anonymous",
        href: interLatinWoff2,
      },
      // No avatar preloads here, and that is measured. React 19 already emits
      // `<link rel="preload" as="image">` during SSR for every `<img>` it
      // renders, so the faces on the page being served are hinted without a
      // hand-written list; a list can only add the faces that are NOT on it.
      // An earlier revision preloaded all 27 files to chase the owner's
      // "flickering on refresh" report. Captured over CDP on 2026-08-19 with
      // and without it, cache disabled and cache enabled, on `/` and
      // `/contacts`: identical painted-frame counts and percentages, with the
      // images decoded at 175ms with the list and 201ms without — inside the
      // run-to-run noise. All it bought was 17 off-page fetches per load.
    ],
  }),
  shellComponent: RootDocument,
})

function RootDocument({ children }: { children: React.ReactNode }) {
  const { language } = Route.useLoaderData()

  return (
    // suppressHydrationWarning on both elements: next-themes' inline script
    // sets the class and colorScheme before React hydrates, so the server HTML
    // and the DOM React finds are expected to differ here.
    // data-timezone：浏览器端的 DISPLAY_TIMEZONE 从这里读（features/shared/date-time.tsx）
    <html
      lang={language === "zh" ? "zh-CN" : "en"}
      data-timezone={DISPLAY_TIMEZONE}
      suppressHydrationWarning
    >
      <head>
        <HeadContent />
        {/* No border guard here, and none is wanted. The one thing this app
            does about the dev server's ~250ms `currentColor` border flash is a
            single line of CSS — `*{@apply border-border}` sits in
            `@layer utilities` rather than `@layer base` in `app/styles.css`.
            The full measurement, the mechanism, and the proof that production
            is unaffected are all recorded there.
            Seven attempts to fix it from HERE — preloads, fallback delays, a
            `class` guard on <html>, `data-css-pending`, a `--css-ready`
            variant, a React effect — all failed for the same reason: the
            tokens are never missing, so every gate keyed on "is the CSS ready"
            is already satisfied while the border is still black. */}
      </head>
      <body suppressHydrationWarning>
        {/* Server-rendered inside <body>, so next-themes emits its pre-paint
            script into the HTML and there is no flash of the wrong theme. No
            storageKey is passed anywhere in the app: the key is next-themes'
            default, "theme". */}
        <ThemeProvider
          attribute="class"
          defaultTheme="system"
          enableSystem
          disableTransitionOnChange
        >
          <LanguageProvider initialLanguage={language}>
            <QueryProvider>{children}</QueryProvider>
          </LanguageProvider>
          {/* `bottom-left`, not sonner's `bottom-right` default. Every feature
              sheet in this app floats on the right with its primary action
              (Save / Edit / Send invite) in a bottom-right action bar, and the
              toaster ships `z-index: 999999999` — measured, a toast landed
              exactly on the Member Profile panel's Edit button and
              `document.elementFromPoint` returned the toast, so the click did
              nothing until the toast timed out. Bottom-left clears every sheet
              width and every centred dialog; the only thing under it is the
              sidebar's own footer, which is behind the sheet scrim anyway.

              `toastOptions` carries the owner's 2026-08-12 call ("xamma
              toaster larni iconi saccess bolsin"): the success check renders
              in `--success` instead of the near-white `--popover-foreground`
              it inherits. Done HERE and not in `components/ui/sonner.tsx`,
              which is CLI-owned — the next `shadcn add sonner` would wipe an
              edit there. `toast: "cn-toast"` is repeated because
              `toastOptions` from props REPLACES the primitive's object rather
              than merging with it; dropping it would take the toast's own
              class with it. */}
          {/* bottom-RIGHT, not bottom-left: the sidebar's account chip sits in
              the bottom-left corner on every route, and a left-anchored toast
              covered it for the four seconds it was on screen — the account
              menu simply could not be clicked after any action that toasts.
              Nothing occupies the bottom-right of the content column. */}
          <Toaster
            position="bottom-right"
            toastOptions={{
              classNames: {
                toast: "cn-toast",
                success: "[&_[data-icon]]:text-success",
              },
            }}
          />
        </ThemeProvider>
        {/* 不挂 TanStackDevtools：本仓库里它和 solid-js 那条依赖链
               对不上版本，浏览器每次加载都抛 "Cannot use 'in' operator to search
               for 'subscribe' in undefined"。 */}
        <Scripts />
      </body>
    </html>
  )
}
