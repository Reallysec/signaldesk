// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `profile-5`.
 * Source: https://reui.io/r/base-nova/profile-5.json (components/notification-matrix-card.tsx)
 * Preview: https://reui.io/preview/base/profile-5
 *
 * Verbatim. Mechanical changes only:
 *   1. `"use client"` stripped — `components.json` has `rsc: false`.
 *   2. `IconPlaceholder` resolved to its `lucide` prop.
 *   3. 接旧页 src/features/settings/notifications 的两个总开关：表头 Email / In App
 *      各加一个 Switch，对应 /me 的 emailNotifications / pushNotifications；总开关
 *      关掉时该列的行级 Checkbox 置灰。行级 Checkbox 改受控，落
 *      preferences.notifications.matrix[行 id][列 id]，没存过的格子按开启算。
 */

import { Badge } from "@/components/reui/badge"

import { cn } from "@/lib/utils"
import { Card, CardContent, CardFooter } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Switch } from "@/components/ui/switch"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

import {
  getCollaborationNotifications,
  getNotificationChannels,
  type NotificationChannel,
  type NotificationChannelId,
  type NotificationPreference,
} from "./data"
import { useLanguage } from "@/context/language-provider"

export type MatrixState = Record<
  string,
  Partial<Record<NotificationChannelId, boolean>>
>

export interface NotificationMatrixCardProps {
  channels: Record<NotificationChannelId, boolean>
  onChannelChange: (channel: NotificationChannelId, on: boolean) => void
  matrix: MatrixState
  onCellChange: (
    itemId: string,
    channel: NotificationChannelId,
    on: boolean
  ) => void
}

function NotificationTableRow({
  item,
  channelList,
  channels,
  matrix,
  onCellChange,
}: {
  item: NotificationPreference
  channelList: NotificationChannel[]
} & Pick<NotificationMatrixCardProps, "channels" | "matrix" | "onCellChange">) {
  const { t } = useLanguage()
  return (
    <TableRow>
      {/* Table */}
      <TableCell className="py-3.5 pr-6 pl-5 align-middle">
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="text-sm leading-5 font-medium">{item.title}</p>
          <p className="text-xs leading-5 text-muted-foreground">
            {item.description}
          </p>
        </div>
      </TableCell>

      {channelList.map((channel, index) => (
        <TableCell
          key={channel.id}
          className={cn(
            "w-[8rem] min-w-[8rem] py-3.5 align-middle",
            index === channelList.length - 1 ? "pr-5 pl-0" : "px-0"
          )}
        >
          <div className="flex justify-center">
            {item.channels.includes(channel.id) ? (
              <Checkbox
                checked={matrix[item.id]?.[channel.id] !== false}
                disabled={!channels[channel.id]}
                onCheckedChange={(on) => onCellChange(item.id, channel.id, on)}
                aria-label={t("account.prefs.cellAria", item.title, channel.label)}
              />
            ) : (
              <span className="text-muted-foreground" aria-hidden="true">
                –
              </span>
            )}
          </div>
        </TableCell>
      ))}
    </TableRow>
  )
}

export function NotificationMatrixCard({
  channels,
  onChannelChange,
  matrix,
  onCellChange,
}: NotificationMatrixCardProps) {
  const { t } = useLanguage()
  const NOTIFICATION_CHANNELS = getNotificationChannels(t)
  const COLLABORATION_NOTIFICATIONS = getCollaborationNotifications(t)
  return (
    <Card className="gap-0 p-0">
      {/* Content */}
      <CardContent className="p-0">
        <div className="flex items-center justify-between gap-3 border-b px-5 py-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <p className="text-sm font-medium">
              {t("account.prefs.deliveryRules")}
            </p>
            <p className="text-xs text-muted-foreground">
              {t("account.prefs.deliveryRulesDesc")}
            </p>
          </div>
          <Badge size="default" variant="secondary">
            {t(
              "account.prefs.typesCount",
              String(COLLABORATION_NOTIFICATIONS.length)
            )}
          </Badge>
        </div>

        <ScrollArea className="w-full whitespace-nowrap [&>[data-slot=scroll-area-scrollbar][data-orientation=vertical]]:hidden">
          <div className="min-w-[44rem]">
            <Table className="w-full table-fixed">
              <TableHeader>
                <TableRow>
                  <TableHead className="w-[27rem] min-w-[27rem] py-3 pr-6 pl-5 font-semibold">
                    {t("account.prefs.alertType")}
                  </TableHead>

                  {NOTIFICATION_CHANNELS.map((channel, index) => (
                    <TableHead
                      key={channel.id}
                      className={cn(
                        "w-[8.5rem] min-w-[8.5rem] py-3 text-center text-xs font-medium whitespace-nowrap text-muted-foreground",
                        index === NOTIFICATION_CHANNELS.length - 1
                          ? "pr-5 pl-0"
                          : "px-0"
                      )}
                    >
                      <div className="flex items-center justify-center gap-1.5 whitespace-nowrap">
                        <span className="text-muted-foreground [&_svg]:size-4">
                          {channel.icon}
                        </span>
                        <span>{channel.label}</span>
                        <Switch
                          size="sm"
                          checked={channels[channel.id]}
                          onCheckedChange={(on) => onChannelChange(channel.id, on)}
                          aria-label={t("account.prefs.channelAria", channel.label)}
                        />
                      </div>
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>

              <TableBody>
                {COLLABORATION_NOTIFICATIONS.map((item) => (
                  <NotificationTableRow
                    key={item.id}
                    item={item}
                    channelList={NOTIFICATION_CHANNELS}
                    channels={channels}
                    matrix={matrix}
                    onCellChange={onCellChange}
                  />
                ))}
              </TableBody>
            </Table>
          </div>
        </ScrollArea>
      </CardContent>

      {/* Footer */}
      <CardFooter className="border-t px-5 py-4">
        <p className="text-sm text-muted-foreground">
          {t("account.prefs.footerNote")}
        </p>
      </CardFooter>
    </Card>
  )
}
