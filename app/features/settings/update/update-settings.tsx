// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 壳同 features/settings/components/general-settings.tsx：`Frame dense` +
 * SettingField 行 + FrameFooter，只换数据源与文案。
 *
 * 旧页 src/features/settings/update/index.tsx 的一张 Card 对应这一张 Frame。
 * 卡头右侧的「检查更新」照 user-groups-panel 的卡头动作位；下载按钮进
 * FrameFooter，有可用更新且未暂存时才可点。
 *
 * 状态行的判定跟旧页一样：已暂存的版本正好等于可用版本才算「待安装」，
 * 否则暂存的是旧包，仍要重新下载。
 *
 * 一键安装（1.2.5 起）：updater 侧车可用时 FrameFooter 多一个「立即安装」，确认后
 * 每 2 秒轮询 /install。app 重启那二十来秒请求必然失败，这段时间显示「重启中」
 * 而不是报错；恢复后 running_version 等于目标版本即完成。updater 不可用时保持
 * 原来的「在宿主执行 rst-update.sh」提示。
 */

import { useEffect, useRef, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { ArrowUpRightIcon, DownloadIcon, RefreshCwIcon, RocketIcon, ShieldAlertIcon } from "lucide-react"
import { toast } from "sonner"

import { useLanguage } from "@/context/language-provider"
import { Alert, AlertDescription, AlertTitle } from "@/components/reui/alert"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/reui/badge"
import {
  Frame,
  FrameFooter,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@/components/reui/frame"
import { Button, buttonVariants } from "@/components/ui/button"
import { FieldDescription, FieldGroup } from "@/components/ui/field"
import { SettingField } from "@/features/settings/components/setting-field"
import { cn } from "@/lib/utils"

import {
  ACTIVE_INSTALL_STATES,
  installFinished,
  installKeys,
  releaseKeys,
  useCheckRelease,
  useDownloadRelease,
  useInstallRelease,
  useInstallStatus,
  useReleaseStatus,
  type InstallInfo,
  type InstallState,
  type ReleaseResult,
} from "./api"
import { ReleaseNotes, UpgradeAttention } from "./release-notes"

type Phase = InstallState | "restarting" | "stalled"

const PHASE_BADGE: Record<Phase, "primary-light" | "warning-light" | "success-light" | "destructive-light"> = {
  queued: "primary-light",
  verifying: "primary-light",
  installing: "warning-light",
  restarting: "warning-light",
  healthy: "success-light",
  rolled_back: "destructive-light",
  failed: "destructive-light",
  stalled: "destructive-light",
}

export function UpdateSettings({
  initialData,
}: {
  initialData?: ReleaseResult
}) {
  const { t } = useLanguage()
  const queryClient = useQueryClient()
  const { data, error, isFetching } = useReleaseStatus(initialData)
  const check = useCheckRelease()
  const download = useDownloadRelease()

  // 一键安装。clicked：本页点过「立即安装」；其余状态都从 /install 的结果推出来，不另存。
  const [clicked, setClicked] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const installQ = useInstallStatus(clicked)
  const installMut = useInstallRelease()
  const info = installQ.data
  const install = info?.install ?? null
  const updaterReady = info?.updater.available === true
  // 结局：healthy 且本进程已是目标版本才算完成（只看 healthy 可能读到的还是旧进程）。
  // 请求失败时（重启中）不下结论
  const finished = !installQ.isError && installFinished(info)
  // 打开页面时已有安装在进行（别的管理员点的、或刷新了页面）也跟进度
  const watching =
    !finished && (clicked || (!!install && ACTIVE_INSTALL_STATES.has(install.state)))
  // 本页点过的那次安装的结局，进度行接着显示；stalled = 跟进太久没进展，放弃轮询
  const stalled = !!info?.stalled
  const result = clicked && finished ? install : null

  // 跟过的安装到了结局：提示一次（按 updated_at 去重），并刷新版本信息
  const followed = useRef(false)
  const notified = useRef<string | null>(null)
  useEffect(() => {
    if (watching) followed.current = true
  }, [watching])
  useEffect(() => {
    if (!finished || !followed.current) return
    const key = stalled ? "stalled" : `${install?.version}@${install?.updated_at}`
    if (notified.current === key) return
    notified.current = key
    void queryClient.invalidateQueries({ queryKey: releaseKeys.status })
    void queryClient.invalidateQueries({ queryKey: releaseKeys.history })
    if (stalled) {
      toast.error(t("settings.update.stalledDesc"))
    } else if (install?.state === "healthy") {
      toast.success(t("settings.update.installDone", install.version ?? ""), {
        duration: Infinity,
        action: { label: t("settings.update.reload"), onClick: () => window.location.reload() },
      })
    } else {
      toast.error(t("settings.update.installFailed", install?.message ?? ""))
    }
  }, [finished, stalled, install, queryClient, t])

  // 重启期间请求失败（连接被拒 / 反代 502）是预期内的：显示「重启中」，不报错
  const phase: Phase | null = watching
    ? installQ.isError || install?.state === "healthy"
      ? "restarting"
      : (install?.state ?? "queued")
    : clicked && stalled
      ? "stalled"
      : (result?.state ?? null)
  const progressText = watching
    ? installQ.isError
      ? t("settings.update.restartingDesc")
      : install?.message || install?.log?.at(-1) || t("settings.update.installProgressDesc")
    : stalled
      ? t("settings.update.stalledDesc")
      : result?.message || t("settings.update.installProgressDesc")

  // 两种「看不到」：403 是说明不是报错；其他错误照抛出的文案显示。
  // 安装中 app 会重启，这期间的请求失败不算「看不到」
  const blocked =
    data?.forbidden ??
    (error && !watching
      ? error instanceof Error
        ? error.message
        : t("settings.update.fetchError")
      : null)

  if (blocked) {
    return (
      <Alert variant="warning">
        <ShieldAlertIcon aria-hidden="true" />
        <AlertTitle>{t("settings.update.title")}</AlertTitle>
        <AlertDescription>
          {t("settings.update.adminOnly")} {blocked}
        </AlertDescription>
      </Alert>
    )
  }

  const status = data?.status ?? null
  const running = status?.staged?.running_version ?? "-"
  const available = status?.available?.version ?? null
  const notes = status?.available?.notes ?? []
  const staged = status?.staged?.staged_version ?? null
  const stagedReady = !!staged && staged === available
  const checking = check.isPending || isFetching
  const checkDisabled = status?.updateCheck === "disabled"

  return (
    <Frame dense className="w-full">
      <FrameHeader className="flex-row flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <FrameTitle className="flex items-center gap-2 text-balance">
            {t("settings.update.title")}
          </FrameTitle>
        </div>
        {/* app standard: 32px controls */}
        <Button
          variant="outline"
          size="default"
          disabled={checking || checkDisabled}
          onClick={() =>
            check.mutate(undefined, {
              onSuccess: (body) =>
                toast.success(
                  body.available
                    ? t("settings.update.checkFound")
                    : t("settings.update.checkNone")
                ),
              onError: (e) => toast.error(e.message),
            })
          }
        >
          <RefreshCwIcon className={cn(checking && "animate-spin")} aria-hidden="true" />
          {t("settings.update.checkNow")}
        </Button>
      </FrameHeader>

      <FramePanel className="p-0">
        <FieldGroup className="gap-0">
          {status ? (
            <>
              <SettingField
                title={t("settings.update.current")}
                description={t("settings.update.currentDesc")}
                contentClassName="sm:items-end"
              >
                <span className="text-sm font-mono sm:text-end">{running}</span>
              </SettingField>

              <SettingField
                title={t("settings.update.available")}
                description={
                  checkDisabled
                    ? t("settings.update.checkDisabled")
                    : t("settings.update.availableDesc")
                }
                contentClassName="sm:items-end"
              >
                {available ? (
                  <Badge variant="primary-light" size="default" className="font-mono">
                    {available}
                  </Badge>
                ) : (
                  <Badge variant="success-outline" size="default">
                    {t("settings.update.upToDate")}
                  </Badge>
                )}
              </SettingField>

              <SettingField
                title={t("settings.update.stageStatus")}
                description={
                  stagedReady
                    ? updaterReady
                      ? t("settings.update.installHintAgent")
                      : t("settings.update.installHint")
                    : t("settings.update.stageDesc")
                }
                last={!phase}
                contentClassName="sm:items-end"
              >
                {download.isPending ? (
                  <Badge variant="warning-outline" size="default">
                    {t("settings.update.downloading")}
                  </Badge>
                ) : stagedReady ? (
                  <Badge variant="success-outline" size="default">
                    {t("settings.update.stagedReady")}
                  </Badge>
                ) : staged ? (
                  <Badge variant="outline" size="default" className="font-mono">
                    {staged}
                  </Badge>
                ) : (
                  <FieldDescription className="text-xs sm:text-end">{t("common.none")}</FieldDescription>
                )}
              </SettingField>

              {phase ? (
                <SettingField
                  title={t("settings.update.installProgress")}
                  description={progressText}
                  last
                  contentClassName="sm:items-end"
                >
                  <Badge variant={PHASE_BADGE[phase]} size="default">
                    {t(`settings.update.state.${phase}`)}
                    {install?.version || result?.version ? (
                      <span className="font-mono">{result?.version ?? install?.version}</span>
                    ) : null}
                  </Badge>
                </SettingField>
              ) : null}
            </>
          ) : (
            <FieldDescription className="px-4 py-4 text-xs">{t("common.loading")}</FieldDescription>
          )}
        </FieldGroup>
      </FramePanel>

      {available ? (
        // 跨多个版本时说明很长，限高滚动，别把下面的安装按钮推出屏幕
        <FramePanel data-testid="available-notes" className="max-h-[28rem] overflow-y-auto">
          <ReleaseNotes notes={notes} />
        </FramePanel>
      ) : null}

      <FrameFooter className="flex flex-row flex-wrap items-center justify-end gap-3">
        {/* 自愿订阅：只是外链，本系统不上报任何信息 */}
        <a
          href="https://github.com/reallysec/signaldesk/releases"
          target="_blank"
          rel="noopener noreferrer"
          data-testid="release-notices-link"
          className={cn(buttonVariants({ variant: "link", size: "sm" }), "me-auto px-0")}
        >
          {t("settings.update.subscribe")}
          <ArrowUpRightIcon aria-hidden="true" />
        </a>
        {stagedReady && updaterReady ? (
          <Button
            size="default"
            disabled={watching || installMut.isPending}
            onClick={() => setConfirmOpen(true)}
          >
            <RocketIcon aria-hidden="true" />
            {t("settings.update.installNow")}
          </Button>
        ) : null}
        <Button
          size="default"
          variant={stagedReady && updaterReady ? "outline" : "default"}
          disabled={!available || stagedReady || download.isPending}
          onClick={() =>
            download.mutate(undefined, {
              onSuccess: () => toast.success(t("settings.update.downloadOk")),
              onError: (e) => toast.error(e.message),
            })
          }
        >
          <DownloadIcon aria-hidden="true" />
          {download.isPending
            ? t("settings.update.downloading")
            : t("settings.update.downloadBtn")}
        </Button>
      </FrameFooter>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent className="data-[size=default]:sm:max-w-xl">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("settings.update.confirmTitle", running, staged ?? "")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("settings.update.confirmDesc", running)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="max-h-[45vh] min-w-0 overflow-y-auto empty:hidden">
            <UpgradeAttention notes={notes} />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirmOpen(false)
                if (!staged) return
                installMut.mutate(staged, {
                  onSuccess: (res) => {
                    // 先把本次的 queued 写进缓存再开始跟进度，免得上一次安装的结局被当成这次的
                    queryClient.setQueryData<InstallInfo>(installKeys.status, (old) =>
                      old ? { ...old, install: res.install, stalled: false } : old
                    )
                    setClicked(true)
                    if (res.accepted) toast.success(t("settings.update.installStarted"))
                  },
                  onError: (e) => toast.error(e.message),
                })
              }}
            >
              {t("settings.update.confirmInstall")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Frame>
  )
}
