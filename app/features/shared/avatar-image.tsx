// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * The avatar image, rendered on the server.
 *
 * A drop-in replacement for `AvatarImage` from `@/components/ui/avatar`. It is
 * used with the CLI-owned `Avatar` root, `AvatarFallback` and `AvatarBadge`
 * exactly as before; only the image element itself comes from here.
 *
 * Why it exists. Base UI's `Avatar.Image` never renders during SSR. It starts
 * an off-document `new window.Image()` in a layout effect and returns `null`
 * until that load resolves, so the `<img>` first enters the DOM after
 * hydration. A CDP screencast of the production build measured the cost: on
 * `/contacts` all 25 discs painted empty white with only the primitive's 1px
 * ring around them from 118ms to 175ms, then every image mounted in a single
 * frame. Dev, being slower to hydrate, held the empty discs for 563ms. The
 * images themselves were never the delay: all 27 were in flight at once and
 * the slowest response was 69ms.
 *
 * `delay` on the fallback made it worse rather than better. It was added to
 * stop the initials flashing, and what it actually did was remove the one
 * element that painted before hydration, turning a grey disc with initials
 * into an empty hole.
 *
 * This renders a plain `<img>`, so it is in the server HTML, the preload
 * scanner starts fetching it while the document is still parsing, and it
 * paints with the first frame. The fallback underneath is no longer delayed,
 * so anything the image has not covered yet reads as initials, never as a
 * hole.
 *
 * The fix lives here and not in `components/ui/avatar.tsx` because that file
 * belongs to the shadcn CLI and the next `add` would overwrite it.
 *
 * The error path is real and does not depend on hydration order:
 * `onError` covers a 404 that happens while the page is live, and the ref
 * check covers one that already happened before React attached its handlers.
 * Either way the image unmounts and the fallback beneath it is what shows.
 */

import * as React from "react"

import { cn } from "@/lib/utils"

/** 与 prisma/schema.prisma User.avatar 的默认值一致 */
const DEFAULT_AVATAR = "/brand/rst-mark.svg"

function isDefaultAvatar(src: string): boolean {
  return src.endsWith(DEFAULT_AVATAR)
}

export function AvatarImage({
  className,
  src,
  onError,
  onLoad,
  ...props
}: React.ComponentProps<"img">) {
  const [failedSrc, setFailedSrc] = React.useState<string | null>(null)
  const [loadedSrc, setLoadedSrc] = React.useState<string | null>(null)

  const key = typeof src === "string" ? src : null

  // Runs at mount and whenever `src` changes, which is where an image that
  // finished, or failed, before React reached it gets caught.
  const settle = React.useCallback(
    (node: HTMLImageElement | null) => {
      if (!node || !node.complete) return
      if (node.naturalWidth > 0) setLoadedSrc(key)
      else setFailedSrc(key)
    },
    [key]
  )

  // 没传过头像的人，库里存的是内置默认图 RST 圆环（User.avatar 列默认值）。
  // 2026-11-16 用户反馈右上角在岗头像组里那枚圆环像多余的公司 logo：
  // 默认图一律当没有头像，显示下面的姓名缩写，界面上不再出现厂商标。
  if (!src || failedSrc === key || isDefaultAvatar(src)) return null

  return (
    <img
      data-slot="avatar-image"
      ref={settle}
      src={src}
      // The root is `relative`, so the image sits over the fallback instead of
      // beside it. The rest of the classes are the ones the ReUI primitive
      // ships, unchanged.
      className={cn(
        "absolute inset-0 aspect-square size-full rounded-full object-cover",
        // Once the photo is up, the initials underneath are decoration that
        // would otherwise be read out a second time.
        loadedSrc === key && "[&~[data-slot=avatar-fallback]]:invisible",
        className
      )}
      onLoad={(event) => {
        setLoadedSrc(key)
        onLoad?.(event)
      }}
      onError={(event) => {
        setFailedSrc(key)
        onError?.(event)
      }}
      {...props}
    />
  )
}
