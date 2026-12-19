// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * The one CSV writer in this template.
 *
 * Export buttons used to fire a toast saying the export was ready and then
 * hand the user nothing. This makes them real: the rows on screen are
 * serialised and the browser downloads them. No backend is involved, so the
 * demo behaves the way the finished product will.
 *
 * `customize:` swap the call site for your own endpoint if the export should
 * be generated server-side; the signature is deliberately data-in, file-out.
 */

/** RFC 4180: wrap in quotes when the value contains a quote, comma or newline. */
function escapeCell(value: unknown): string {
  const text =
    value === null || value === undefined
      ? ""
      : typeof value === "number"
        ? String(value)
        : String(value)

  return /["\n\r,]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

export type CsvColumn<TRow> = {
  header: string
  value: (row: TRow) => unknown
}

export function toCsv<TRow>(rows: TRow[], columns: CsvColumn<TRow>[]): string {
  const head = columns.map((column) => escapeCell(column.header)).join(",")
  const body = rows.map((row) =>
    columns.map((column) => escapeCell(column.value(row))).join(",")
  )
  // CRLF, which is what Excel expects.
  return [head, ...body].join("\r\n")
}

/**
 * Writes `csv` to the user's downloads as `filename`.
 *
 * The BOM is what makes Excel read the file as UTF-8 rather than mangling any
 * non-ASCII name in it.
 */
export function downloadCsv(filename: string, csv: string) {
  // \uFEFF as an escape, not the literal character: a raw BOM in the source
  // trips eslint's no-irregular-whitespace.
  const blob = new Blob([`\uFEFF${csv}`], {
    type: "text/csv;charset=utf-8;",
  })
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
  // Revoking immediately can cancel the download in some browsers.
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
