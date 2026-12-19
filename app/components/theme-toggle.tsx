// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { Laptop, Moon, Sun } from "lucide-react"
import { useTheme } from "next-themes"

import { Button } from "@/components/ui/button"
import { useMounted } from "@/hooks/use-mounted"
import { cn } from "@/lib/utils"

const THEMES = [
  { value: "light", label: "Light", Icon: Sun },
  { value: "dark", label: "Dark", Icon: Moon },
  { value: "system", label: "System", Icon: Laptop },
] as const

export interface ThemeToggleProps {
  className?: string
}

/**
 * Light / dark / system, as a segmented radio group.
 *
 * Three visible options rather than a two-way switch, because "system" is a
 * real preference and a switch cannot express it: a user on system-dark who
 * toggles to light has no way back to following the OS.
 */
export function ThemeToggle({ className }: ThemeToggleProps) {
  const { theme, setTheme } = useTheme()
  const mounted = useMounted()

  // `theme` is undefined until next-themes has read storage on the client, so
  // the server render and the first client render both show "system".
  const current = mounted ? (theme ?? "system") : "system"

  return (
    <div
      role="radiogroup"
      aria-label="Theme"
      className={cn(
        "inline-flex items-center gap-0.5 rounded-full bg-muted/60 p-0.5",
        className
      )}
    >
      {THEMES.map(({ value, label, Icon }) => {
        const active = current === value
        return (
          <Button
            key={value}
            type="button"
            variant="ghost"
            size="icon-xs"
            role="radio"
            aria-checked={active}
            aria-label={label}
            title={label}
            onClick={() => setTheme(value)}
            className={cn(
              "rounded-full",
              active
                ? "bg-background text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            <Icon aria-hidden="true" />
          </Button>
        )
      })}
    </div>
  )
}
