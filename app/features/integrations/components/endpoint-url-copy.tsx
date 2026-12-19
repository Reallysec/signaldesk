// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `settings-8` (endpoint-url-copy.tsx).
 * Preview: https://reui.io/preview/base/settings-8
 *
 * IconPlaceholder resolved to lucide; tooltip text and aria labels go through
 * i18n. `value` is what gets copied; `display` (optional) is what is shown,
 * for the old page's masked secret with an eye toggle. Otherwise verbatim.
 */

import { CheckIcon, CopyIcon } from "lucide-react"
import { useCopyToClipboard } from "@/hooks/use-copy-to-clipboard"

import { useLanguage } from "@/context/language-provider"
import { Button } from "@/components/ui/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"

// ── Endpoint URL Copy ──

export function EndpointUrlCopy({
  label,
  value,
  display,
}: {
  label: string
  value: string
  display?: React.ReactNode
}) {
  const { t } = useLanguage()
  const { copyToClipboard, isCopied } = useCopyToClipboard()

  return (
    <span className="group/url inline-flex max-w-full items-center gap-1 align-top">
      <code className="text-foreground/90 max-w-full min-w-0 truncate text-xs">
        {display ?? value}
      </code>

      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="text-muted-foreground shrink-0 opacity-100 transition-opacity duration-200 focus-visible:opacity-100 sm:opacity-0 sm:group-focus-within/url:opacity-100 sm:group-hover/url:opacity-100"
              aria-label={`${isCopied ? t("common.copied") : t("common.copy")} ${label}`}
              onClick={() => copyToClipboard(value)}
            />
          }
        >
          {isCopied ? (
            <CheckIcon className="text-green-600" aria-hidden="true" />
          ) : (
            <CopyIcon aria-hidden="true" />
          )}
        </TooltipTrigger>

        <TooltipContent>
          {isCopied ? t("common.copied") : t("common.copy")}
        </TooltipContent>
      </Tooltip>
    </span>
  )
}
