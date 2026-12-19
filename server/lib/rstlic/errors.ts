// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * RST 授权 SDK —— 错误类型(TS port of the python SDK exceptions)。
 *
 * 设计原则与 Python 参考一致:
 *  - LicenseError    —— 任何验签/解析/格式/绑定/过期失败(本地 gate 抛出)。
 *  - FeatureLocked   —— SEC-CC-1 密封特征解不开。调用方必须 fail-safe:
 *                       特征不可用,产品其余照跑(红线要求,绝不回落明文)。
 *  - RSTLic*         —— 在线传输层语义,决定客户端该 raise 还是降级宽容。
 */

/** 验签 / 解析 / 格式 / 绑定 / 过期 失败。 */
export class LicenseError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LicenseError'
  }
}

/**
 * 某个 premium 特征在本机用本许可证无法解封。
 * 调用方应当作"特征不可用"处理并保持产品继续运行(fail-safe),
 * 绝不崩溃、也绝不回落到明文实现。
 */
export class FeatureLocked extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FeatureLocked'
  }
}

/** 在线传输层错误基类。 */
export class RSTLicError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RSTLicError'
  }
}

/** 服务端报告许可证已吊销 —— 调用方应切到只读/降级。 */
export class RSTLicRevoked extends RSTLicError {
  constructor(message: string) {
    super(message)
    this.name = 'RSTLicRevoked'
  }
}

/** 服务端返回 4xx —— license_id 不符 / 过期 / max_nodes 到顶等,真·拒绝。 */
export class RSTLicRejected extends RSTLicError {
  constructor(message: string) {
    super(message)
    this.name = 'RSTLicRejected'
  }
}

/** 服务端 5xx / 超时 / 网络失败 —— 视为瞬时,不可立刻锁死用户。 */
export class RSTLicUnavailable extends RSTLicError {
  constructor(message: string) {
    super(message)
    this.name = 'RSTLicUnavailable'
  }
}

/**
 * 本机读不到任何硬件标识(machine-id / MAC 全空)。
 * 硬失败是刻意的(SEC-FP-1):调用方必须把它上抛给用户(通常拒绝激活),
 * 而不是回落到可猜的公开输入哈希。
 */
export class RSTLicHardwareUnavailable extends RSTLicError {
  constructor(message: string) {
    super(message)
    this.name = 'RSTLicHardwareUnavailable'
  }
}
