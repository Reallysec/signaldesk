// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Seed data for the sign-in screen.
 *
 * Ported from @reui/auth-9 · https://reui.io/blocks/auth-9
 *   Structure, field names and cell coordinates are the block's. What changed
 *   is the CONTENT, which is the one thing the fidelity clause lets a template
 *   change — and here it had to:
 *
 *   1. 证言与背景客户标 2026-09-14 整体删掉（登录页不放假客户评价），
 *      这里只剩三个社交登录按钮的图标。
 *
 *   The three social providers keep their real marks. That is the sanctioned
 *   exception: a "Continue with Google" button genuinely integrates with
 *   Google, so the mark is a fact rather than an endorsement.
 */

import type { ReactNode } from "react"

import { Apple } from "@/components/ui/svgs/apple"
import { AppleDark } from "@/components/ui/svgs/appleDark"
import { GithubDark } from "@/components/ui/svgs/githubDark"
import { GithubLight } from "@/components/ui/svgs/githubLight"
import { Google } from "@/components/ui/svgs/google"

export type AuthProvider = {
  id: string
  label: string
  logo: ReactNode
}

/** The block's own light/dark swap, kept so a mark reads on either surface. */
function ThemeLogo({ light, dark }: { light: ReactNode; dark: ReactNode }) {
  return (
    <>
      <span aria-hidden="true" className="dark:hidden">
        {light}
      </span>
      <span aria-hidden="true" className="hidden dark:block">
        {dark}
      </span>
    </>
  )
}

export const AUTH9_SOCIAL_PROVIDERS: AuthProvider[] = [
  {
    id: "google",
    label: "Continue with Google",
    logo: <Google aria-hidden="true" data-icon="inline-start" />,
  },
  {
    id: "apple",
    label: "Continue with Apple",
    logo: (
      <ThemeLogo
        light={<Apple aria-hidden="true" data-icon="inline-start" />}
        dark={<AppleDark aria-hidden="true" data-icon="inline-start" />}
      />
    ),
  },
  {
    id: "github",
    label: "Continue with GitHub",
    logo: (
      <ThemeLogo
        light={<GithubLight aria-hidden="true" data-icon="inline-start" />}
        dark={<GithubDark aria-hidden="true" data-icon="inline-start" />}
      />
    ),
  },
]
