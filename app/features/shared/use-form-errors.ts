// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { useCallback, useState } from "react"

/**
 * The one validation pattern every form in this template uses.
 *
 * The error key IS the control's DOM id. That is what lets `validate()` find
 * the first bad control, scroll it into view and focus it without threading
 * refs through the tree, and it is why a key that matches no real id renders
 * its message nowhere. Check every key against the JSX.
 */
export type FieldRule = () => string | undefined

export type FormRules = Record<string, FieldRule>

export function useFormErrors() {
  const [errors, setErrors] = useState<Record<string, string>>({})

  const setError = useCallback((id: string, rule?: FieldRule) => {
    const message = rule?.()
    setErrors((current) => {
      if (!message) {
        if (!(id in current)) return current
        const next = { ...current }
        delete next[id]
        return next
      }
      return { ...current, [id]: message }
    })
  }, [])

  const clearError = useCallback((id: string) => {
    setErrors((current) => {
      if (!(id in current)) return current
      const next = { ...current }
      delete next[id]
      return next
    })
  }, [])

  const resetErrors = useCallback(() => setErrors({}), [])

  const validate = useCallback((rules: FormRules) => {
    const found: Record<string, string> = {}
    for (const [id, rule] of Object.entries(rules)) {
      const message = rule()
      if (message) found[id] = message
    }
    setErrors(found)

    const firstId = Object.keys(rules).find((id) => id in found)
    if (firstId) {
      const el = document.getElementById(firstId)
      el?.scrollIntoView({ block: "center" })
      el?.focus({ preventScroll: true })
      return false
    }
    return true
  }, [])

  return { errors, validate, setError, clearError, resetErrors }
}
