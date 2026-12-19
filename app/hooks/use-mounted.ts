// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { useSyncExternalStore } from "react"

const subscribe = () => () => {}

/**
 * True once the component has mounted on the client, false during the server
 * render and the first client render.
 *
 * Anything that reads a browser-only value (localStorage, matchMedia, the
 * resolved theme) has to render the server's answer first or hydration
 * mismatches. useSyncExternalStore gives that in one pass, without the
 * setState-in-effect that a `useState(false)` + `useEffect` pair needs.
 */
export function useMounted() {
  return useSyncExternalStore(
    subscribe,
    () => true,
    () => false
  )
}
