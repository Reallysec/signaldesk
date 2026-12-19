// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 升级弹窗 —— ReUI dialog-14（OAuth 授权确认）的骨架：顶上一条「产品 ··· 锁」的
 * 图标轨，标题 + 一句说明，两行说明条，底部「取消 / 主操作」。原区块中间那组单选
 * 卡片删了：这里没有要选的东西，只有一个去向（许可页）。与 EAC 同一个做法，跨产品一致。
 *
 * 全站只挂一个（app-shell 里），两条路弹出来是同一个框：付费动作前端直接
 * openUpgrade(...)；写请求被后端 402 拦下时 lib/api.ts 广播同一个事件兜底。
 */

import { useEffect, useRef, useState, type ReactElement } from "react"
import { useNavigate } from "@tanstack/react-router"
import { ArrowUpRightIcon, ClockIcon, KeyRoundIcon, LockIcon, type LucideIcon } from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemSeparator,
  ItemTitle,
} from "@/components/ui/item"
import { PRODUCT_MARK } from "@/features/app-shell/components/logo"
import { UPGRADE_EVENT, type UpgradeDetail } from "@/lib/api"

import { PAID_FEATURES, useCanManageLicense, type LicensedFeature } from "./edition-badge"
import { TrialAnchor } from "./trial-link"

function NoteRow({
  icon: Icon,
  title,
  description,
  render,
}: {
  icon: LucideIcon
  title: string
  description: string
  /** 给了就整行渲染成这个元素（外链），行尾加外链图标 */
  render?: ReactElement
}) {
  return (
    <Item className="flex-nowrap items-center" render={render}>
      <Item className="flex size-9 shrink-0 items-center justify-center border-2 border-background bg-muted p-0 shadow-[0_1px_3px_0_rgba(0,0,0,0.14)] dark:border [&_svg]:size-4 [&_svg]:text-accent-foreground">
        <Icon aria-hidden="true" />
      </Item>
      <ItemContent className="min-w-0 gap-0.5">
        <ItemTitle>{title}</ItemTitle>
        {/* ItemDescription 默认截两行；弹窗只有 3 条说明且英文比中文长，截掉就读不全了 */}
        <ItemDescription className="line-clamp-none">{description}</ItemDescription>
      </ItemContent>
      {render ? (
        <ItemActions className="shrink-0 text-muted-foreground [&_svg]:size-4">
          <ArrowUpRightIcon aria-hidden="true" />
        </ItemActions>
      ) : null}
    </Item>
  )
}

function isLicensedFeature(key: string | undefined): key is LicensedFeature {
  return (PAID_FEATURES as readonly string[]).includes(key ?? "")
}

export function UpgradeHost() {
  const { t } = useLanguage()
  const navigate = useNavigate()
  const canManage = useCanManageLicense()
  const [detail, setDetail] = useState<UpgradeDetail | null>(null)
  // 打开时焦点落在主操作上：试用整行是外链，默认焦点若落在它上面，回车就跳出站外
  const primaryRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const onUpgrade = (e: Event) => setDetail((e as CustomEvent<UpgradeDetail>).detail)
    window.addEventListener(UPGRADE_EVENT, onUpgrade)
    return () => window.removeEventListener(UPGRADE_EVENT, onUpgrade)
  }, [])

  const feature = isLicensedFeature(detail?.feature) ? detail.feature : null
  // 只有一档付费版，标题恒定；说明按原因：某项功能 / 兜底
  const title = t("upgrade.needEnt")
  const description = feature ? t(`edition.feature.${feature}`) : t("edition.gateBody")

  function go(hash?: string) {
    setDetail(null)
    void navigate({ to: "/settings/license", hash })
  }

  return (
    <Dialog open={detail !== null} onOpenChange={(open) => !open && setDetail(null)}>
      <DialogContent initialFocus={primaryRef} className="flex max-h-[min(88vh,36rem)] min-h-0 max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden shadow-none **:data-[slot=dialog-close]:top-3 **:data-[slot=dialog-close]:right-3 sm:max-w-sm">
        <div className="flex shrink-0 flex-col items-center gap-4 pt-4">
          <div className="flex items-center justify-center gap-2" aria-hidden="true">
            <Item className="size-9 items-center justify-center p-0">
              <ItemMedia variant="icon" className="size-auto">
                <img src={PRODUCT_MARK} alt="" className="size-5" draggable={false} />
              </ItemMedia>
            </Item>
            <div className="flex items-center gap-1">
              <span className="size-1 rounded-full bg-muted-foreground/30" />
              <span className="size-1 rounded-full bg-muted-foreground/30" />
              <span className="size-1 rounded-full bg-muted-foreground/30" />
            </div>
            <Item className="size-9 items-center justify-center p-0">
              <ItemMedia variant="icon" className="size-auto [&_svg]:size-5">
                <LockIcon />
              </ItemMedia>
            </Item>
          </div>
          <DialogHeader className="items-center gap-1! text-center">
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
        </div>

        <ItemGroup className="gap-2">
          <ItemSeparator />
          {canManage ? (
            <NoteRow icon={KeyRoundIcon} title={t("upgrade.noteImport")} description={t("upgrade.noteImportDesc")} />
          ) : (
            <NoteRow icon={KeyRoundIcon} title={t("upgrade.noteAdmin")} description={t("edition.askAdmin")} />
          )}
          {/* 「先试用」整行是官网外链，与各 Copilot 产品同一个位置 */}
          <NoteRow
            icon={ClockIcon}
            title={t("upgrade.applyTrial")}
            description={t("upgrade.noteTrialDesc")}
            render={<TrialAnchor />}
          />
        </ItemGroup>

        <DialogFooter className="shrink-0 flex-col! items-stretch gap-2">
          <div className="grid w-full grid-cols-2 gap-2">
            <DialogClose render={<Button type="button" variant="outline" className="w-full" />}>
              {t("common.cancel")}
            </DialogClose>
            <Button ref={primaryRef} type="button" className="w-full" onClick={() => go(canManage ? undefined : "editions")}>
              {canManage ? t("edition.importLicense") : t("edition.compare")}
            </Button>
          </div>
          {canManage ? (
            <Button type="button" variant="link" size="sm" className="self-center" onClick={() => go("editions")}>
              {t("edition.compare")}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
