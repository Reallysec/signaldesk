// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
// 版本号只在 package.json 维护：开发（tsx）、测试（vitest）、构建（esbuild）都直接读它。
// 用具名导入，esbuild 只把 version 这一个字段打进产物，不带 dependencies 等其余内容。
export { version as APP_VERSION } from '../../package.json'
