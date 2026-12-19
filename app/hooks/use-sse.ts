// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { useEffect, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"

import { useAuthStore } from "@/stores/auth-store"

export type SseStatus = "connecting" | "connected" | "reconnecting"

/**
 * 连接 SSE 实时事件流，按事件类型刷掉对应的 React Query 缓存。
 *
 * 返回连接状态，供 UI 在断线与重连时给提示，避免用户把停更的旧数据当成最新的。
 *
 * EventSource 只在 useEffect 里创建，所以 SSR 期间不会执行，不需要额外的环境判断。
 */
export function useSse(): SseStatus {
  const queryClient = useQueryClient()
  const user = useAuthStore((state) => state.auth.user)
  const [status, setStatus] = useState<SseStatus>("connecting")

  // 依赖只看身份，不看 user 对象本身：/_app 每次 router.invalidate()（改在线档位、
  // 切租户、改资料）都会产生新的 user 对象，按对象比较就会断开重连，中间的事件丢掉。
  // 只有换人或换租户时流的内容才真的不同。
  const userId = user?.userId
  const tenantId = user?.tenantId

  useEffect(() => {
    if (!userId) return

    const onMessage = (event: MessageEvent) => {
      try {
        const data = JSON.parse(event.data)
        switch (data.type) {
          case "TICKET_CREATED":
          case "TICKET_UPDATED":
          case "TICKET_STATUS_CHANGED":
          case "TICKET_ASSIGNED":
            queryClient.invalidateQueries({ queryKey: ["tickets"] })
            queryClient.invalidateQueries({
              queryKey: ["ticket", data.payload?.ticketId],
            })
            queryClient.invalidateQueries({ queryKey: ["dashboard"] })
            // 新工单、指派会同时产生站内通知
            queryClient.invalidateQueries({ queryKey: ["notifications"] })
            break
          case "ALERT_RECEIVED":
            queryClient.invalidateQueries({ queryKey: ["alerts"] })
            queryClient.invalidateQueries({ queryKey: ["dashboard"] })
            break
          case "NOTIFICATION":
            queryClient.invalidateQueries({ queryKey: ["notifications"] })
            break
          case "ONCALL_CHANGED":
            // 值班 / 呼叫 / 交接有变化（payload 恒空）：刷掉值班区全部缓存
            queryClient.invalidateQueries({ queryKey: ["oncall"] })
            break
          case "ONCALL_PAGE":
            // 呼到了我（服务端只推给被呼的人）：值班区与站内信一起刷
            queryClient.invalidateQueries({ queryKey: ["oncall"] })
            queryClient.invalidateQueries({ queryKey: ["notifications"] })
            break
          default:
            // 认不出来的事件一律当通知处理，宁可多刷一次通知也不要漏推
            queryClient.invalidateQueries({ queryKey: ["notifications"] })
            break
        }
      } catch {
        // 心跳注释行不是 JSON，解析失败属正常
      }
    }

    const onError = () => {
      // EventSource 自带重连，这里只把状态标成 reconnecting 让 UI 提示，
      // 重连成功后 onopen 会改回 connected。自己再写一套重试只会跟它打架。
      setStatus("reconnecting")
    }

    let es: EventSource
    const open = () => {
      es = new EventSource("/api/sse/events", { withCredentials: true })
      es.onopen = () => setStatus("connected")
      es.onmessage = onMessage
      es.onerror = onError
    }
    open()

    // 离开页面时主动断开：页面进了浏览器的往返缓存，连接会继续占着，连开几个页面就把
    // 同源 6 条的额度用光，后面所有请求都排队。从缓存里回来（persisted）再连上，
    // 中间漏掉的推送靠整体刷新补齐
    const onHide = () => es.close()
    const onShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return
      open()
      void queryClient.invalidateQueries()
    }
    window.addEventListener("pagehide", onHide)
    window.addEventListener("pageshow", onShow)

    return () => {
      window.removeEventListener("pagehide", onHide)
      window.removeEventListener("pageshow", onShow)
      es.close()
      setStatus("connecting")
    }
  }, [userId, tenantId, queryClient])

  return status
}
