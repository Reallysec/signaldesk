// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * The signed-in agent's availability.
 *
 * Design decision. This slot on the footer card used to carry the
 * operator's ROLE ("Admin"). A role is the wrong thing to spend the most-looked
 * at pixels in the app on: it never changes inside a session, the operator
 * already knows it, and it already appears where it is actionable — with its
 * full description on `/account/profile` and as a column on the Team grid. In a
 * 227px sidebar it also cost the email its room; the gap had to be tightened by
 * 8px to stop `nick@reui.io` truncating behind it.
 *
 * Availability is what a help desk needs there instead. It decides whether the
 * router hands this agent the next ticket, it changes many times a day, and it
 * is the one fact about themselves an agent has to be able to set without
 * leaving the queue.
 *
 * It also gives the avatar's status dot a meaning. The dot shipped hard-coded
 * green: nothing set it, nothing read it, and it could not be changed — a
 * control that ships inert, which the standard forbids by name. Ring, dot and
 * pill all read this one value now, so they cannot disagree.
 *
 * NOT the Team page's `MemberStatus` (Active / Invited / Suspended /
 * Deactivated). That is the seat's lifecycle — whether the account exists at
 * all. This is whether the person behind it is at their desk right now. Both
 * hold at once: an Active member who is Away.
 *
 * Labels are deliberately short. "Online" measures 45px against the 49px
 * "Admin" it replaces, so the email gets its room back rather than losing more.
 *
 * customize: read and write this through your presence service, and have the
 * ticket router read it before it assigns.
 *
 * SignalDesk: the value lives in User.preferences.availability (see
 * features/app-shell/api.ts). `labelKey` / `hintKey` are the dictionary keys;
 * `label` / `hint` are the Chinese fallback text used until the keys land in
 * app/locales (the block shipped Online / Away / Busy here).
 */

import type { ReactNode } from "react"

import { ClockIcon, CircleDotIcon, MinusCircleIcon } from "lucide-react"

export const AVAILABILITY_IDS = ["online", "away", "busy"] as const

export type AvailabilityId = (typeof AVAILABILITY_IDS)[number]

export type Availability = {
  id: AvailabilityId
  labelKey: string
  /** What it means for routing. Read out in the menu's own label. */
  hintKey: string
  /** The dot on the avatar. */
  dot: string
  /** The ring around the avatar. */
  ring: string
  icon: ReactNode
}

export const AVAILABILITY: Record<AvailabilityId, Availability> = {
  online: {
    id: "online",
    labelKey: "availability.online",
    hintKey: "availability.onlineHint",
    dot: "bg-success",
    ring: "ring-success",
    icon: <CircleDotIcon className="size-3.5" aria-hidden="true" />,
  },
  away: {
    id: "away",
    labelKey: "availability.away",
    hintKey: "availability.awayHint",
    dot: "bg-warning",
    ring: "ring-warning",
    icon: <ClockIcon className="size-3.5" aria-hidden="true" />,
  },
  busy: {
    id: "busy",
    labelKey: "availability.busy",
    hintKey: "availability.busyHint",
    dot: "bg-destructive",
    ring: "ring-destructive",
    icon: <MinusCircleIcon className="size-3.5" aria-hidden="true" />,
  },
}

export const AVAILABILITY_ORDER: Availability[] = AVAILABILITY_IDS.map(
  (id) => AVAILABILITY[id]
)
