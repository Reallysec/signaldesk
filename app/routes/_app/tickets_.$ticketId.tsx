// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { createFileRoute, getRouteApi, notFound } from "@tanstack/react-router"

import {
  ApiGetError,
  fetchAssignableUsers,
  fetchTicketDetail,
  useAssignableUsers,
  useTicket,
  type AssignableUser,
  type TicketDetail as TicketDetailData,
} from "@/features/tickets/api"
import { TicketDetail } from "@/features/tickets/components/detail-page/ticket-detail"
import { type PortalTicketDetail } from "@/features/portal/api"
import { PortalTicketDetailPage } from "@/features/portal/components/portal-ticket-detail"

// 当前用户给关注 / 取消关注用；取 _app 的 loader 而不是 auth store，SSR 期间 store 是空的
const appRoute = getRouteApi("/_app")

const REPORTER_ROLE = "CUSTOMER_USER"

/**
 * 工单详情页 /tickets/:ticketId。
 *
 * 文件名里的下划线（tickets_.）让它不嵌在 /tickets 路由之下：列表页没有 Outlet，
 * 详情是一整页，不是列表里的一个格子。
 *
 * 首屏在 loader 里取：apiFetch 在服务端转发 Cookie，SSR 直接出有内容的页面；
 * 可指派的人一并预取，右栏处理人下拉第一次打开就有选项。404 交给根路由的
 * notFoundComponent，不在这里另画一个空页。
 *
 * 报单人（门户里点进来的）走门户版详情：后端给他的是收窄过的工单 + 对外评论，
 * 也不去取可指派人员（/api/users 对报单人是 403，取了整页就挂在错误页上）。
 */
export const Route = createFileRoute("/_app/tickets_/$ticketId")({
  loader: async ({ params, parentMatchPromise }) => {
    const parent = await parentMatchPromise
    const reporter = parent.loaderData?.user?.role === REPORTER_ROLE
    const [ticket, users] = await Promise.all([
      fetchTicketDetail(params.ticketId).catch((error: unknown) => {
        // 按状态码判，报错文案随 app-language 变（英文是 "Ticket not found"）
        if (error instanceof ApiGetError && error.status === 404) throw notFound()
        throw error
      }),
      reporter ? Promise.resolve([] as AssignableUser[]) : fetchAssignableUsers(),
    ])
    return { ticket, users, reporter }
  },
  component: TicketDetailPage,
})

function TicketDetailPage() {
  const { ticket, users, reporter } = Route.useLoaderData()
  const { ticketId } = Route.useParams()
  if (reporter) {
    return <PortalTicketDetailPage ticketId={ticketId} initialData={ticket as unknown as PortalTicketDetail} />
  }
  return <StaffTicketDetail ticketId={ticketId} initialTicket={ticket} users={users} />
}

function StaffTicketDetail({
  ticketId,
  initialTicket,
  users,
}: {
  ticketId: string
  initialTicket: TicketDetailData
  users: AssignableUser[]
}) {
  const { user } = appRoute.useLoaderData()
  // 预取的那份作 initialData，之后每一笔写操作 invalidate 后从这里回源
  const { data: ticket } = useTicket(ticketId, initialTicket)
  // 只为把预取的人员灌进缓存，右栏与评论的 @提及读同一个 queryKey
  useAssignableUsers(users)

  return (
    <div className="mx-auto flex w-full max-w-[71rem] flex-col gap-5">
      <TicketDetail ticket={ticket ?? initialTicket} currentUserId={user?.userId ?? null} />
    </div>
  )
}
