// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/**
 * `KNOWN_ERROR` -> `KnownError`，拼 `itsm.pStatusKnownError` / `asset.typeNetworkDevice`
 * 这类字典键的驼峰片段。
 *
 * why 收在这里：assets / itsm 各写了一份一模一样的，而它的正则不直观
 * （`(^|_)(.)` 同时吃掉首字母和下划线），抄错一次就是整页文案全变回英文枚举。
 */
export function toKey(v: string): string {
  return v.toLowerCase().replace(/(^|_)(.)/g, (_, __, c: string) => c.toUpperCase())
}
