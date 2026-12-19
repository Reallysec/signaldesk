// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * SIEM 同步：工单状态回写到 Splunk ES 的结果，按关联告警逐条显示
 * （Alert.closedInSiem / closedInSiemAt / siemCloseError，由 soc/connectors/siem-sync.ts 写）。
 *
 * 只有 Splunk 告警会回写，所以没有 Splunk 告警的工单整块不渲染。
 */

import { useLanguage } from "@/context/language-provider"
import { Badge } from "@/components/reui/badge"
import { Frame, FrameDescription, FrameHeader, FramePanel, FrameTitle } from "@/components/reui/frame"
import { DateTimeText } from "@/features/shared/date-time"

import type { RelatedAlert } from "../../api"

export function SiemSyncFrame({ alerts }: { alerts: RelatedAlert[] }) {
  const { t } = useLanguage()
  const splunk = alerts.filter((a) => a.sourcePlatform === "SPLUNK")
  if (splunk.length === 0) return null

  return (
    <Frame stacked spacing="sm" className="w-full">
      <FrameHeader className="gap-0.5">
        <FrameTitle>{t("siemSync.title")}</FrameTitle>
        <FrameDescription>{t("siemSync.desc")}</FrameDescription>
      </FrameHeader>
      <FramePanel>
        <ul className="flex flex-col divide-y divide-border">
          {splunk.map((alert) => (
            <li key={alert.id} className="flex flex-col gap-1 py-2 first:pt-0 last:pb-0">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate text-sm" title={alert.title}>
                  {alert.title}
                </span>
                {alert.siemCloseError ? (
                  <Badge variant="destructive-light" size="default">
                    {t("siemSync.failed")}
                  </Badge>
                ) : alert.closedInSiem ? (
                  <Badge variant="success-light" size="default">
                    {t("siemSync.closed")}
                  </Badge>
                ) : (
                  <Badge variant="secondary" size="default">
                    {t("siemSync.open")}
                  </Badge>
                )}
              </div>
              {alert.closedInSiem && alert.closedInSiemAt ? (
                <p className="text-xs text-muted-foreground">
                  {t("siemSync.closedAt")}
                  <DateTimeText value={alert.closedInSiemAt} />
                </p>
              ) : null}
              {alert.siemCloseError ? (
                <p className="text-xs break-all text-destructive">
                  {t("siemSync.lastError")}
                  {alert.siemCloseError}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      </FramePanel>
    </Frame>
  )
}
