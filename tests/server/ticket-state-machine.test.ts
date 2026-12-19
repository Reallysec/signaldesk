// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { describe, it, expect } from 'vitest'
import {
  TICKET_STATUSES,
  TERMINAL_STATUSES,
  OPEN_TICKET_STATUSES,
  VALID_TRANSITIONS,
  canTransition,
  nextStatesFrom,
  assertTransition,
  isTicketStatus,
  InvalidTicketTransitionError,
} from '../../server/services/ticket-state-machine'

describe('ticket-state-machine', () => {
  describe('isTicketStatus', () => {
    it('accepts every defined status', () => {
      for (const s of TICKET_STATUSES) expect(isTicketStatus(s)).toBe(true)
    })

    it('rejects unknown / malformed values', () => {
      expect(isTicketStatus('DONE')).toBe(false)
      expect(isTicketStatus('')).toBe(false)
      expect(isTicketStatus(undefined)).toBe(false)
      expect(isTicketStatus(null)).toBe(false)
      expect(isTicketStatus(42)).toBe(false)
    })
  })

  describe('canTransition — happy paths', () => {
    const cases: Array<[string, string]> = [
      ['NEW', 'TRIAGE'],
      ['NEW', 'IN_PROGRESS'],
      ['NEW', 'CLOSED'],
      ['TRIAGE', 'IN_PROGRESS'],
      ['TRIAGE', 'PENDING'],
      ['IN_PROGRESS', 'PENDING'],
      ['IN_PROGRESS', 'RESOLVED'],
      ['PENDING', 'IN_PROGRESS'],
      ['PENDING', 'RESOLVED'],
      ['RESOLVED', 'CLOSED'],
      ['RESOLVED', 'REOPENED'],
      ['CLOSED', 'REOPENED'],
      ['REOPENED', 'TRIAGE'],
      ['REOPENED', 'IN_PROGRESS'],
    ]
    for (const [from, to] of cases) {
      it(`allows ${from} -> ${to}`, () => {
        expect(canTransition(from, to)).toBe(true)
      })
    }
  })

  describe('canTransition — illegal paths', () => {
    it('forbids self-transitions', () => {
      for (const s of TICKET_STATUSES) {
        expect(canTransition(s, s)).toBe(false)
      }
    })

    it('forbids jumping from NEW directly to RESOLVED', () => {
      expect(canTransition('NEW', 'RESOLVED')).toBe(false)
    })

    it('forbids reopening from TRIAGE / IN_PROGRESS (those are not terminal)', () => {
      expect(canTransition('TRIAGE', 'REOPENED')).toBe(false)
      expect(canTransition('IN_PROGRESS', 'REOPENED')).toBe(false)
    })

    it('forbids moving backwards from CLOSED except through REOPENED', () => {
      expect(canTransition('CLOSED', 'IN_PROGRESS')).toBe(false)
      expect(canTransition('CLOSED', 'NEW')).toBe(false)
      expect(canTransition('CLOSED', 'REOPENED')).toBe(true)
    })

    it('rejects unknown status names', () => {
      expect(canTransition('FOO', 'CLOSED')).toBe(false)
      expect(canTransition('NEW', 'BAR')).toBe(false)
    })
  })

  describe('nextStatesFrom', () => {
    it('returns the configured successors', () => {
      expect([...nextStatesFrom('NEW')]).toEqual(['TRIAGE', 'IN_PROGRESS', 'CLOSED'])
      expect([...nextStatesFrom('CLOSED')]).toEqual(['REOPENED'])
    })

    it('returns empty list for unknown statuses', () => {
      expect(nextStatesFrom('FOO')).toEqual([])
    })
  })

  describe('assertTransition', () => {
    it('is a no-op when transition is valid', () => {
      expect(() => assertTransition('NEW', 'TRIAGE')).not.toThrow()
    })

    it('throws InvalidTicketTransitionError with structured from/to', () => {
      let caught: unknown
      try {
        assertTransition('NEW', 'RESOLVED')
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(InvalidTicketTransitionError)
      expect((caught as InvalidTicketTransitionError).from).toBe('NEW')
      expect((caught as InvalidTicketTransitionError).to).toBe('RESOLVED')
    })
  })

  describe('VALID_TRANSITIONS integrity', () => {
    it('every destination is itself a known status', () => {
      for (const [from, tos] of Object.entries(VALID_TRANSITIONS)) {
        for (const to of tos) {
          expect(isTicketStatus(to)).toBe(true)
          // No self-loops baked into the map
          expect(to).not.toBe(from)
        }
      }
    })

    it('is frozen against mutation', () => {
      expect(Object.isFrozen(VALID_TRANSITIONS)).toBe(true)
    })
  })

  describe('OPEN_TICKET_STATUSES', () => {
    // 未结案口径曾在 asset / assignment / user-group 各抄一份，
    // 改成从终态派生后，这条用例钉住两者互斥且合起来覆盖全部状态。
    it('与终态互斥，并且合起来恰好是全部状态', () => {
      for (const s of OPEN_TICKET_STATUSES) expect(TERMINAL_STATUSES).not.toContain(s)
      expect([...OPEN_TICKET_STATUSES, ...TERMINAL_STATUSES].sort()).toEqual(
        [...TICKET_STATUSES].sort()
      )
    })

    it('is frozen against mutation', () => {
      expect(Object.isFrozen(OPEN_TICKET_STATUSES)).toBe(true)
    })
  })
})
