// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.

/**
 * 复制文本，返回是否成功。
 * why 要回退：navigator.clipboard 只在 HTTPS 或 localhost 下存在，用 http://内网IP 访问时
 * 是 undefined，直接调用会抛错。
 */
export async function copyText(value: string): Promise<boolean> {
  if (navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(value)
      return true
    } catch {
      // 权限被拒等情况，走下面的回退
    }
  }
  const area = document.createElement("textarea")
  area.value = value
  area.readOnly = true
  area.style.position = "fixed"
  area.style.opacity = "0"
  // 放进当前焦点所在的容器：弹窗会锁住焦点，挂在 body 上的输入框选不中
  const active = document.activeElement
  const host = active?.closest("[role=dialog]") ?? document.body
  host.appendChild(area)
  area.select()
  try {
    return document.execCommand("copy")
  } catch {
    return false
  } finally {
    area.remove()
    if (active instanceof HTMLElement) active.focus()
  }
}
