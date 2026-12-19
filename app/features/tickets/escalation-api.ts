// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { useMutation } from "@tanstack/react-query"

import { mutate, useInvalidateDetail } from "@/features/tickets/api"

// 手动升级工单的数据层，接口在 server/routes/ticket-escalation.ts。

export const ESCALATION_LEVELS = ["L1", "L2", "L3"] as const
export type EscalationLevel = (typeof ESCALATION_LEVELS)[number]

export function useEscalateTicket(ticketId: string) {
  const invalidate = useInvalidateDetail(ticketId)
  return useMutation({
    mutationFn: (input: { toLevel?: EscalationLevel; reason: string }) =>
      mutate<{ fromLevel: string; toLevel: string; targetGroup?: string | null }>(
        `/api/tickets/${ticketId}/escalate`,
        "POST",
        input
      ),
    onSettled: invalidate,
  })
}
