// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * Ported from ReUI block `form-8`.
 * Source: https://reui.io/r/base-nova/form-8.json (components/quick-copy-panel.tsx)
 * Preview: https://reui.io/preview/base/form-8
 *
 * Structure, class strings and control mix are the block's. What changed:
 *
 *   - `"use client"` stripped; `IconPlaceholder` replaced by the lucide icon
 *     it named.
 *   - "Quick Copy" (env block per framework) became 接入示例: the Select picks
 *     an endpoint (create / get ticket, ingest alert) and the panel shows its
 *     curl snippet; data in ./data.ts. The `=`-split env highlighting of
 *     SnippetLine became a plain line with `#` comments dimmed.
 *   - Stack icons dropped (endpoints have none); the option's second line is
 *     the scope the endpoint requires.
 */

import type { ReactNode } from "react"
import { CopyIcon } from "lucide-react"
import { ScrollArea as ScrollAreaPrimitive } from "@base-ui/react/scroll-area"

import { useLanguage } from "@/context/language-provider"
import { useMounted } from "@/hooks/use-mounted"
import { HelpTip } from "@/features/shared/help-tip"
import {
  Frame,
  FrameHeader,
  FramePanel,
  FrameTitle,
} from "@/components/reui/frame"
import { Button } from "@/components/ui/button"
import { ButtonGroup } from "@/components/ui/button-group"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

import { API_EXAMPLES, HOST_TOKEN, TITLE_TOKEN, type ApiExample, type ExampleValue } from "./data"

function HorizontalCodeScroll({ children }: { children: ReactNode }) {
  return (
    <ScrollAreaPrimitive.Root data-slot="scroll-area" className="relative min-w-0">
      <ScrollAreaPrimitive.Viewport
        data-slot="scroll-area-viewport"
        className="focus-visible:ring-ring/50 size-full rounded-lg transition-[color,box-shadow] outline-none focus-visible:ring-[3px] focus-visible:outline-1"
      >
        <ScrollAreaPrimitive.Content data-slot="scroll-area-content">
          {children}
        </ScrollAreaPrimitive.Content>
      </ScrollAreaPrimitive.Viewport>
      <ScrollAreaPrimitive.Scrollbar
        data-slot="scroll-area-scrollbar"
        data-orientation="horizontal"
        orientation="horizontal"
        className="flex touch-none p-px transition-colors select-none data-horizontal:h-2.5 data-horizontal:flex-col data-horizontal:border-t data-horizontal:border-t-transparent data-vertical:h-full data-vertical:w-2.5 data-vertical:border-l data-vertical:border-l-transparent"
      >
        <ScrollAreaPrimitive.Thumb
          data-slot="scroll-area-thumb"
          className="relative flex-1 rounded-full bg-white/30"
        />
      </ScrollAreaPrimitive.Scrollbar>
      <ScrollAreaPrimitive.Corner />
    </ScrollAreaPrimitive.Root>
  )
}

function ExampleSelect({
  value,
  onValueChange,
  triggerClassName = "w-full sm:w-52",
}: {
  value: ExampleValue
  onValueChange: (value: ExampleValue) => void
  triggerClassName?: string
}) {
  const { t } = useLanguage()
  const selected = API_EXAMPLES.find((x) => x.value === value) ?? API_EXAMPLES[0]

  return (
    <Select
      value={value}
      onValueChange={(nextValue) => {
        if (nextValue) onValueChange(nextValue as ExampleValue)
      }}
    >
      <SelectTrigger aria-label={t("apiKey.exampleSelect")} className={triggerClassName}>
        <SelectValue>
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate">{t(selected.labelKey, selected.labelFallback)}</span>
          </span>
        </SelectValue>
      </SelectTrigger>
      <SelectContent align="end" alignItemWithTrigger={false} className="bg-background">
        <SelectGroup>
          {API_EXAMPLES.map((example) => (
            <SelectItem key={example.value} value={example.value}>
              <span className="flex min-w-0 flex-col">
                <span>{t(example.labelKey, example.labelFallback)}</span>
                <span className="text-muted-foreground truncate font-mono text-xs">
                  {example.scope}
                </span>
              </span>
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  )
}

function SnippetLine({ line, index }: { line: string; index: number }) {
  const isComment = line.startsWith("#")
  return (
    <div className="grid min-w-max grid-cols-[2.25rem_minmax(32rem,1fr)]">
      <span className="px-2 text-right text-neutral-500 tabular-nums select-none">
        {index + 1}
      </span>
      <code className={isComment ? "px-3 text-neutral-500" : "px-3 text-neutral-100"}>
        {line}
      </code>
    </div>
  )
}

export function QuickCopyPanel({
  selectedExample,
  onExampleChange,
  onCopy,
}: {
  selectedExample: ApiExample
  onExampleChange: (value: ExampleValue) => void
  onCopy: (value: string, label: string) => void
}) {
  const { t } = useLanguage()
  const mounted = useMounted()
  // window.origin 只有客户端有：SSR 先出占位主机，挂载后换成当前站点
  const host = mounted ? window.location.origin : "https://signaldesk.example.com"
  const lines = selectedExample.snippet.map((line) =>
    line.replace(HOST_TOKEN, host).replace(TITLE_TOKEN, t("apiKey.exampleTicketTitle"))
  )
  const snippet = lines.join("\n")
  const label = t(selectedExample.labelKey, selectedExample.labelFallback)

  return (
    <Frame stacked spacing="sm" className="w-full">
      <FrameHeader className="gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-col gap-0.5">
          <FrameTitle className="flex items-center gap-2">
            {t("apiKey.exampleTitle")}
            <HelpTip label={t("apiKey.exampleTitle")} text={t("apiKey.exampleDesc")} />
          </FrameTitle>
        </div>
        <ButtonGroup className="w-full sm:w-auto">
          <ExampleSelect
            value={selectedExample.value}
            onValueChange={onExampleChange}
            triggerClassName="min-w-0 flex-1 sm:w-48"
          />
          <Button
            type="button"
            variant="outline"
            aria-label={t("apiKey.exampleCopy")}
            onClick={() => onCopy(snippet, label)}
          >
            <CopyIcon data-icon="inline-start" aria-hidden="true" />
            {t("common.copy")}
          </Button>
        </ButtonGroup>
      </FrameHeader>

      <FramePanel className="bg-neutral-900 p-0 text-neutral-100">
        <HorizontalCodeScroll>
          <pre className="w-max min-w-full py-3 font-mono text-xs leading-6">
            {lines.map((line, index) => (
              <SnippetLine key={`${selectedExample.value}-${index}`} line={line} index={index} />
            ))}
          </pre>
        </HorizontalCodeScroll>
      </FramePanel>
    </Frame>
  )
}
