// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 新建 / 编辑外部连接器的抽屉。外壳与字段写法照 inbound/mailbox-sheet.tsx。
 *
 * 类型只在新建时可选（AWS / Splunk）；编辑时 kind 固定，config 整段提交（后端按 kind 整段校验）。
 * Splunk token：后端只回 hasSecret，编辑时留空即不改；改了 baseUrl 必须重填（后端同样拦）。
 */

import { useState, type FormEvent } from "react"
import { KeyRoundIcon, TagIcon } from "lucide-react"

import { useLanguage } from "@/context/language-provider"
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@/components/ui/input-group"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { EditorSheet } from "@/features/settings/components/settings-dialogs"
import { useFormErrors } from "@/features/shared/use-form-errors"

import type {
  ConnectorCreateInput,
  ConnectorKind,
  ConnectorUpdateInput,
  SocConnector,
} from "./api"

const FORM_ID = "soc-connector-form"
const KINDS: ConnectorKind[] = ["AWS", "SPLUNK"]

const ACCOUNT_RE = /^\d{12}$/
const REGION_RE = /^[a-z]{2}(-gov)?-[a-z]+-\d{1,2}$/
const ROLE_ARN_RE = /^arn:aws(-cn|-us-gov)?:iam::(\d{12}):role\/[\w+=,.@/-]{1,512}$/
const EXTERNAL_ID_RE = /^[\w+=,.@:/-]{2,1224}$/

const RESPOND_PLACEHOLDER = `{
  "wafIpSets": [{ "region": "ap-southeast-1", "name": "signaldesk-block", "id": "..." }],
  "dnsFirewallDomainLists": [{ "region": "ap-southeast-1", "id": "rslvr-fdl-..." }],
  "isolationSecurityGroups": { "vpc-...": "sg-..." }
}`

/** 空 = 不配（返回 {}）；不是 JSON 对象返回 null。字段级校验交给后端 strictObject */
function parseRespond(raw: string): Record<string, unknown> | null {
  if (!raw.trim()) return {}
  try {
    const v: unknown = JSON.parse(raw)
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function parseList(raw: string): string[] {
  return [...new Set(raw.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean))]
}

/** 同 server/services/soc/connectors/schemas.ts 的 SPLUNK_INDEX：不允许通配 */
const INDEX_RE = /^[a-z0-9_][a-z0-9_-]{0,79}$/
/** 同 schemas.ts 的 esOwner */
const ES_USER_RE = /^[A-Za-z0-9_.@-]{1,100}$/
/** ES 8 默认的 disposition：3 误报-检测逻辑有误、4 误报-数据不准、5 其他、6 无法判定 */
const FP_DISPOSITIONS = ["3", "4", "5", "6"] as const

export type ConnectorSaveInput =
  | { id: string; patch: ConnectorUpdateInput }
  | { id?: undefined; create: ConnectorCreateInput }

export function ConnectorSheet({
  open,
  onOpenChange,
  onSave,
  source,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 抛错表示保存失败，表单留在原地 */
  onSave: (input: ConnectorSaveInput) => Promise<void>
  source: SocConnector | null
}) {
  const { t } = useLanguage()
  const isEdit = source !== null

  const [kind, setKind] = useState<ConnectorKind>("AWS")
  const [name, setName] = useState("")
  const [enabled, setEnabled] = useState(true)
  // AWS
  const [accountId, setAccountId] = useState("")
  const [regions, setRegions] = useState("")
  const [investigateRoleArn, setInvestigateRoleArn] = useState("")
  const [respondRoleArn, setRespondRoleArn] = useState("")
  const [externalId, setExternalId] = useState("")
  // 处置资源是几张列表，用 JSON 录入（同自动化规则的「高级（JSON）」），后端 strictObject 再校验一遍
  const [respondJson, setRespondJson] = useState("")
  // Splunk
  const [baseUrl, setBaseUrl] = useState("")
  const [token, setToken] = useState("")
  const [verifyTls, setVerifyTls] = useState(true)
  const [enterpriseSecurity, setEnterpriseSecurity] = useState(false)
  const [privateNetwork, setPrivateNetwork] = useState(false)
  const [allowedIndexes, setAllowedIndexes] = useState("")
  const [esOwner, setEsOwner] = useState("")
  // 分析员标为误报的告警在 ES 里记成哪个 disposition；"" = 不写
  const [fpDisposition, setFpDisposition] = useState("")

  const [pending, setPending] = useState(false)
  const { errors, validate, clearError, resetErrors } = useFormErrors()

  const [loadedId, setLoadedId] = useState<string | null>(null)
  if (open && source && loadedId !== source.id) {
    setLoadedId(source.id)
    setKind(source.kind)
    setName(source.name)
    setEnabled(source.enabled)
    if (source.kind === "AWS") {
      setAccountId(source.config.accountId)
      setRegions(source.config.regions.join(", "))
      setInvestigateRoleArn(source.config.investigateRoleArn)
      setRespondRoleArn(source.config.respondRoleArn ?? "")
      setExternalId(source.config.externalId)
      setRespondJson(source.config.respond ? JSON.stringify(source.config.respond, null, 2) : "")
    } else {
      setBaseUrl(source.config.baseUrl)
      setVerifyTls(source.config.verifyTls)
      setEnterpriseSecurity(source.config.enterpriseSecurity)
      setPrivateNetwork(source.config.privateNetwork ?? false)
      setAllowedIndexes((source.config.allowedIndexes ?? []).join(", "))
      setEsOwner(source.config.esOwner ?? "")
      setFpDisposition(source.config.dispositionMap?.FALSE_POSITIVE ?? "")
    }
    setToken("")
    resetErrors()
  }
  if (open && !source && loadedId !== null) setLoadedId(null)

  const originalBaseUrl = source?.kind === "SPLUNK" ? source.config.baseUrl : null
  const baseUrlChanged = isEdit && originalBaseUrl !== baseUrl.trim().replace(/\/+$/, "")

  function roleAccountOk(arn: string) {
    const m = ROLE_ARN_RE.exec(arn.trim())
    return m !== null && m[2] === accountId.trim()
  }

  const awsRules = {
    "conn-account": () =>
      ACCOUNT_RE.test(accountId.trim()) ? undefined : t("socConn.v.accountId"),
    "conn-regions": () => {
      const list = parseList(regions)
      return list.length > 0 && list.every((r) => REGION_RE.test(r))
        ? undefined
        : t("socConn.v.regions")
    },
    "conn-investigate": () =>
      roleAccountOk(investigateRoleArn) ? undefined : t("socConn.v.roleArn"),
    "conn-respond": () =>
      !respondRoleArn.trim() || roleAccountOk(respondRoleArn) ? undefined : t("socConn.v.roleArn"),
    "conn-external": () =>
      EXTERNAL_ID_RE.test(externalId.trim()) ? undefined : t("socConn.v.externalId"),
    "conn-respond-res": () =>
      parseRespond(respondJson) === null ? t("socConn.v.respondJson") : undefined,
  }

  const splunkRules = {
    "conn-baseurl": () => {
      try {
        return new URL(baseUrl.trim()).protocol === "https:" ? undefined : t("socConn.v.baseUrl")
      } catch {
        return t("socConn.v.baseUrl")
      }
    },
    // 新建必填；编辑时只有改了地址才必填
    "conn-token": () =>
      token.trim() || (isEdit && !baseUrlChanged) ? undefined : t("socConn.v.token"),
    "conn-indexes": () =>
      parseList(allowedIndexes).every((x) => INDEX_RE.test(x.toLowerCase()))
        ? undefined
        : t("socConn.v.allowedIndexes"),
    "conn-es-owner": () =>
      !esOwner.trim() || ES_USER_RE.test(esOwner.trim()) ? undefined : t("socConn.v.esOwner"),
  }

  const rules = {
    "conn-name": () => (name.trim() ? undefined : t("validation.nameRequired")),
    ...(kind === "AWS" ? awsRules : splunkRules),
  }

  function reset() {
    setKind("AWS")
    setName("")
    setEnabled(true)
    setAccountId("")
    setRegions("")
    setInvestigateRoleArn("")
    setRespondRoleArn("")
    setExternalId("")
    setBaseUrl("")
    setToken("")
    setVerifyTls(true)
    setEnterpriseSecurity(false)
    setPrivateNetwork(false)
    setAllowedIndexes("")
    setEsOwner("")
    setFpDisposition("")
    resetErrors()
  }

  function handleOpenChange(next: boolean) {
    if (!next) {
      reset()
      setLoadedId(null)
    }
    onOpenChange(next)
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!validate(rules) || pending) return

    const awsConfig = {
      accountId: accountId.trim(),
      regions: parseList(regions),
      investigateRoleArn: investigateRoleArn.trim(),
      ...(respondRoleArn.trim() ? { respondRoleArn: respondRoleArn.trim() } : {}),
      externalId: externalId.trim(),
      ...(respondJson.trim() ? { respond: parseRespond(respondJson) ?? undefined } : {}),
    }
    // 界面只管「误报」这一项；经 API 配的其余键（RESOLVED / CLOSED）原样保留
    const prevMap = source?.kind === "SPLUNK" ? source.config.dispositionMap : undefined
    const nextMap: Record<string, string> = { ...(prevMap ?? {}) }
    delete nextMap.FALSE_POSITIVE
    if (fpDisposition) nextMap.FALSE_POSITIVE = fpDisposition
    const dispositionMap = Object.keys(nextMap).length ? nextMap : undefined
    const splunkConfig = {
      baseUrl: baseUrl.trim(),
      verifyTls,
      enterpriseSecurity,
      privateNetwork,
      // 空列表也要提交：config 整段替换，不提交等于保留不了「清空」
      allowedIndexes: parseList(allowedIndexes).map((x) => x.toLowerCase()),
      ...(esOwner.trim() ? { esOwner: esOwner.trim() } : {}),
      ...(dispositionMap ? { dispositionMap } : {}),
      ...(source?.kind === "SPLUNK" && source.config.statusMap ? { statusMap: source.config.statusMap } : {}),
    }

    let input: ConnectorSaveInput
    if (source) {
      input = {
        id: source.id,
        patch: {
          name: name.trim(),
          enabled,
          config: kind === "AWS" ? awsConfig : splunkConfig,
          ...(kind === "SPLUNK" && token.trim() ? { token: token.trim() } : {}),
        },
      }
    } else {
      input = {
        create:
          kind === "AWS"
            ? { kind, name: name.trim(), enabled, config: awsConfig }
            : { kind, name: name.trim(), enabled, config: splunkConfig, token: token.trim() },
      }
    }

    setPending(true)
    try {
      await onSave(input)
    } catch {
      return
    } finally {
      setPending(false)
    }
    reset()
    setLoadedId(null)
    onOpenChange(false)
  }

  function textField(
    id: string,
    label: string,
    value: string,
    set: (v: string) => void,
    opts: { placeholder?: string; hint?: string; mono?: boolean } = {}
  ) {
    return (
      <Field className="gap-1.5">
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        <Input
          id={id}
          value={value}
          autoComplete="off"
          spellCheck={false}
          placeholder={opts.placeholder}
          className={opts.mono ? "font-mono text-xs" : undefined}
          aria-invalid={Boolean(errors[id])}
          onChange={(event) => {
            set(event.target.value)
            clearError(id)
          }}
        />
        {opts.hint ? <FieldDescription>{opts.hint}</FieldDescription> : null}
        <FieldError>{errors[id]}</FieldError>
      </Field>
    )
  }

  return (
    <EditorSheet
      open={open}
      onOpenChange={handleOpenChange}
      title={isEdit ? t("socConn.dialogEdit") : t("socConn.dialogCreate")}
      description={t("socConn.dialogDesc")}
      formId={FORM_ID}
      onSubmit={handleSubmit}
      pending={pending}
    >
      <Field className="gap-1.5">
        <FieldLabel htmlFor="conn-kind">{t("socConn.fieldKind")}</FieldLabel>
        <Select
          value={kind}
          disabled={isEdit}
          onValueChange={(value) => {
            if (value) {
              setKind(value as ConnectorKind)
              resetErrors()
            }
          }}
        >
          <SelectTrigger id="conn-kind" className="w-full">
            <SelectValue>{t(`socConn.kind.${kind}`)}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {KINDS.map((k) => (
              <SelectItem key={k} value={k}>
                {t(`socConn.kind.${k}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>

      <Field className="gap-1.5">
        <FieldLabel htmlFor="conn-name">{t("socConn.fieldName")}</FieldLabel>
        <InputGroup>
          <InputGroupAddon>
            <InputGroupText>
              <TagIcon aria-hidden="true" />
            </InputGroupText>
          </InputGroupAddon>
          <InputGroupInput
            id="conn-name"
            value={name}
            placeholder={t("socConn.namePlaceholder")}
            aria-invalid={Boolean(errors["conn-name"])}
            onChange={(event) => {
              setName(event.target.value)
              clearError("conn-name")
            }}
          />
        </InputGroup>
        <FieldError>{errors["conn-name"]}</FieldError>
      </Field>

      {kind === "AWS" ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            {textField("conn-account", t("socConn.fieldAccountId"), accountId, setAccountId, {
              placeholder: "111122223333",
              mono: true,
            })}
            {textField("conn-regions", t("socConn.fieldRegions"), regions, setRegions, {
              placeholder: "ap-southeast-1, us-east-1",
              hint: t("socConn.regionsHint"),
              mono: true,
            })}
          </div>
          {textField("conn-investigate", t("socConn.fieldInvestigateRole"), investigateRoleArn, setInvestigateRoleArn, {
            placeholder: "arn:aws:iam::111122223333:role/SignalDesk-Investigate",
            hint: t("socConn.investigateRoleHint"),
            mono: true,
          })}
          {textField("conn-respond", t("socConn.fieldRespondRole"), respondRoleArn, setRespondRoleArn, {
            placeholder: "arn:aws:iam::111122223333:role/SignalDesk-Respond",
            hint: t("socConn.respondRoleHint"),
            mono: true,
          })}
          <Field className="gap-1.5">
            <FieldLabel htmlFor="conn-respond-res">{t("socConn.fieldRespondResources")}</FieldLabel>
            <Textarea
              id="conn-respond-res"
              value={respondJson}
              rows={6}
              spellCheck={false}
              placeholder={RESPOND_PLACEHOLDER}
              className="font-mono text-xs"
              aria-invalid={Boolean(errors["conn-respond-res"])}
              onChange={(event) => {
                setRespondJson(event.target.value)
                clearError("conn-respond-res")
              }}
            />
            <FieldDescription>{t("socConn.respondResourcesHint")}</FieldDescription>
            <FieldError>{errors["conn-respond-res"]}</FieldError>
          </Field>
          {textField("conn-external", t("socConn.fieldExternalId"), externalId, setExternalId, {
            hint: t("socConn.externalIdHint"),
            mono: true,
          })}
        </>
      ) : (
        <>
          {textField("conn-baseurl", t("socConn.fieldBaseUrl"), baseUrl, setBaseUrl, {
            placeholder: "https://splunk.example.com:8089",
            hint: t("socConn.baseUrlHint"),
            mono: true,
          })}

          <Field className="gap-1.5">
            <FieldLabel htmlFor="conn-token">{t("socConn.fieldToken")}</FieldLabel>
            <InputGroup>
              <InputGroupAddon>
                <InputGroupText>
                  <KeyRoundIcon aria-hidden="true" />
                </InputGroupText>
              </InputGroupAddon>
              <InputGroupInput
                id="conn-token"
                type="password"
                autoComplete="new-password"
                value={token}
                placeholder={isEdit && source?.hasSecret ? "••••••••" : undefined}
                aria-invalid={Boolean(errors["conn-token"])}
                onChange={(event) => {
                  setToken(event.target.value)
                  clearError("conn-token")
                }}
              />
            </InputGroup>
            {isEdit ? (
              <FieldDescription>
                {baseUrlChanged ? t("socConn.tokenRequiredOnUrlChange") : t("socConn.tokenHint")}
              </FieldDescription>
            ) : null}
            <FieldError>{errors["conn-token"]}</FieldError>
          </Field>

          <Field orientation="horizontal" className="gap-2">
            <Switch
              id="conn-verify-tls"
              checked={verifyTls}
              onCheckedChange={(checked: boolean) => setVerifyTls(checked)}
            />
            <FieldLabel htmlFor="conn-verify-tls" className="font-normal">
              {t("socConn.fieldVerifyTls")}
            </FieldLabel>
          </Field>
          {!verifyTls ? (
            <FieldDescription className="text-warning">{t("socConn.verifyTlsWarning")}</FieldDescription>
          ) : null}

          <Field orientation="horizontal" className="gap-2">
            <Switch
              id="conn-es"
              checked={enterpriseSecurity}
              onCheckedChange={(checked: boolean) => setEnterpriseSecurity(checked)}
            />
            <FieldLabel htmlFor="conn-es" className="font-normal">
              {t("socConn.fieldEnterpriseSecurity")}
            </FieldLabel>
          </Field>

          {enterpriseSecurity ? (
            <>
              {textField("conn-es-owner", t("socConn.fieldEsOwner"), esOwner, setEsOwner, {
                placeholder: "signaldesk",
                hint: t("socConn.esOwnerHint"),
                mono: true,
              })}
              <Field className="gap-1.5">
                <FieldLabel htmlFor="conn-fp-disposition">{t("socConn.fieldFpDisposition")}</FieldLabel>
                <Select
                  value={fpDisposition || "none"}
                  onValueChange={(value) => value && setFpDisposition(value === "none" ? "" : value)}
                >
                  <SelectTrigger id="conn-fp-disposition" className="w-full">
                    <SelectValue>{t(`socConn.disposition.${fpDisposition || "none"}`)}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {(["none", ...FP_DISPOSITIONS] as const).map((d) => (
                      <SelectItem key={d} value={d}>
                        {t(`socConn.disposition.${d}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FieldDescription>{t("socConn.fpDispositionHint")}</FieldDescription>
              </Field>
            </>
          ) : null}

          <Field orientation="horizontal" className="gap-2">
            <Switch
              id="conn-private"
              checked={privateNetwork}
              onCheckedChange={(checked: boolean) => setPrivateNetwork(checked)}
            />
            <FieldLabel htmlFor="conn-private" className="font-normal">
              {t("socConn.fieldPrivateNetwork")}
            </FieldLabel>
          </Field>
          {privateNetwork ? (
            <FieldDescription>{t("socConn.privateNetworkHint")}</FieldDescription>
          ) : null}

          {textField("conn-indexes", t("socConn.fieldAllowedIndexes"), allowedIndexes, setAllowedIndexes, {
            placeholder: "main, proxy, notable",
            hint: t("socConn.allowedIndexesHint"),
            mono: true,
          })}
        </>
      )}

      <Field orientation="horizontal" className="gap-2">
        <Switch
          id="conn-enabled"
          checked={enabled}
          onCheckedChange={(checked: boolean) => setEnabled(checked)}
        />
        <FieldLabel htmlFor="conn-enabled" className="font-normal">
          {t("socConn.fieldEnabled")}
        </FieldLabel>
      </Field>
    </EditorSheet>
  )
}
