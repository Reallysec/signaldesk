// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Provenance: MIXED from ReUI.
 *
 *   Dialog shell -> @reui/dialog-13's `Dialog` / `DialogContent` /
 *                   `DialogHeader` / `DialogTitle` / `DialogDescription` /
 *                   `DialogFooter` / `DialogClose` composition, including its
 *                   `DialogClose render={<Button type="button" variant="ghost"/>}`
 *                   cancel and its `Button type="submit"` submit. The block
 *                   ships this shell full-screen because it creates a whole
 *                   project; one email domain is a single field, so the
 *                   full-screen size classes are the part not taken.
 *   Form row     -> @reui/dialog-13's create-form row, the same object
 *                   `features/exceptions/components/add-exception-sheet.tsx`
 *                   already reuses in this template: `FieldGroup gap-4`,
 *                   `Field gap-1.5`, `FieldLabel`, and `InputGroup` with an
 *                   `InputGroupAddon`/`InputGroupText` icon. Class strings
 *                   verbatim.
 *
 * The validation wiring is the one pattern this template names:
 * `features/shared/use-form-errors` plus ReUI's `FieldError` under the control,
 * error key === the control's DOM id. The submit button stays enabled — a
 * greyed-out button can never say what is missing — and the form carries
 * `noValidate` so the styled FieldError renders instead of the browser bubble.
 */

import { useState, type FormEvent } from "react"
import { AtSignIcon } from "lucide-react"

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
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@/components/ui/input-group"

import { useFormErrors } from "@/features/shared/use-form-errors"
import { useLanguage } from "@/context/language-provider"

const FORM_ID = "add-domain-form"

/** Matches `example.co`, `mail.example.co.uk` — no scheme, no path, no `@`. */
export const DOMAIN_PATTERN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z]{2,})+$/

export function AddDomainDialog({
  open,
  onOpenChange,
  existing,
  onAdd,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  existing: string[]
  onAdd: (domain: string) => void
}) {
  const { t } = useLanguage()
  const [domain, setDomain] = useState("")
  const { errors, validate, clearError, resetErrors } =
    useFormErrors()

  const normalized = domain.trim().toLowerCase()

  const rules = {
    "add-domain-name": () => {
      if (!normalized)
        return t("settings.general.errDomainRequired")
      if (!DOMAIN_PATTERN.test(normalized))
        return t("settings.general.errDomainInvalid")
      if (existing.includes(normalized))
        return t("settings.general.errDomainExists")
      return undefined
    },
  }

  function handleOpenChange(next: boolean) {
    if (!next) {
      setDomain("")
      resetErrors()
    }
    onOpenChange(next)
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!validate(rules)) return

    onAdd(normalized)
    setDomain("")
    resetErrors()
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {t("settings.general.addDomainTitle")}
          </DialogTitle>
          <DialogDescription>
            {t("settings.general.addDomainHint")}
          </DialogDescription>
        </DialogHeader>

        <form id={FORM_ID} noValidate onSubmit={handleSubmit}>
          <FieldGroup className="gap-4">
            <Field className="gap-1.5">
              <FieldLabel htmlFor="add-domain-name">
                {t("settings.general.domain")}
              </FieldLabel>
              <InputGroup>
                <InputGroupAddon>
                  <InputGroupText>
                    <AtSignIcon aria-hidden="true" />
                  </InputGroupText>
                </InputGroupAddon>
                <InputGroupInput
                  id="add-domain-name"
                  value={domain}
                  placeholder="atlasfreight.com"
                  onChange={(event) => {
                    setDomain(event.target.value)
                    clearError("add-domain-name")
                  }}
                />
              </InputGroup>
              {errors["add-domain-name"] ? (
                <FieldError>{errors["add-domain-name"]}</FieldError>
              ) : null}
            </Field>
          </FieldGroup>
        </form>

        <DialogFooter>
          <DialogClose
            render={<Button type="button" variant="ghost" size="default" />}
          >
            {t("common.cancel")}
          </DialogClose>
          <Button type="submit" form={FORM_ID} size="default">
            {t("settings.general.addDomain")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
