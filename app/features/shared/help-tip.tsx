// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 标题旁的轻提示：一个小问号，悬停出说明。取代原来挂在标题下面的副标题。
 *
 * why（用户 2026-09-13）：副标题都在解释主标题是干什么的，老用户不需要，页面显得臃肿；
 * 新手要的说明放进悬停提示。写法照 features/account/components/field-label-with-hint.tsx
 * （ReUI block profile-3），只是图标换成问号、尺寸跟标题走。
 */

import { CircleHelpIcon } from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

export function HelpTip({ label, text }: { label: string; text: string }) {
  const { t } = useLanguage()
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            className="inline-flex shrink-0 rounded-sm p-0.5 text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            aria-label={t("account.infoAria", label)}
          />
        }
      >
        <CircleHelpIcon aria-hidden="true" className="size-3.5" />
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-xs p-3">
        <p className="text-sm leading-5">{text}</p>
      </TooltipContent>
    </Tooltip>
  )
}
