// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 内置起步模板：旧页 src/features/playbooks/index.tsx 的 TEMPLATES 原样搬来，
 * 纯前端常量，不入库、不污染列表（用户套用后保存出来的才是自己的剧本）。
 *
 * 分类栏是 dialog-5 的形态要求，按模板的告警类型分：每个模板一类，外加「全部」。
 * 分类的文案走 t(key, 兜底)，模板本身的标题与步骤同旧页一样只有中文。
 */

import {
  DatabaseZapIcon,
  KeyRoundIcon,
  LayoutGridIcon,
  MailWarningIcon,
  ShieldAlertIcon,
  type LucideIcon,
} from "lucide-react"

import type { PlaybookStep } from "./api"

export interface PlaybookTemplate {
  key: string
  /** 对应 TEMPLATE_CATEGORIES 的 id */
  categoryId: string
  title: string
  description: string
  tags: string[]
  estimatedDuration: number
  steps: PlaybookStep[]
}

/** dialog-5 的 CategoryRailTone，只留用到的四种加「全部」 */
export type TemplateCategoryTone = "violet" | "rose" | "amber" | "emerald" | "sky"

export interface TemplateCategory {
  id: string
  labelKey: string
  labelZh: string
  noteKey: string
  noteZh: string
  tone: TemplateCategoryTone
  icon: LucideIcon
}

export const TEMPLATE_CATEGORIES: TemplateCategory[] = [
  { id: "all", labelKey: "pb.cat.all", labelZh: "全部模板", noteKey: "pb.cat.allNote", noteZh: "所有内置剧本", tone: "violet", icon: LayoutGridIcon },
  { id: "email", labelKey: "pb.cat.email", labelZh: "邮件威胁", noteKey: "pb.cat.emailNote", noteZh: "钓鱼与垃圾邮件", tone: "rose", icon: MailWarningIcon },
  { id: "malware", labelKey: "pb.cat.malware", labelZh: "恶意软件", noteKey: "pb.cat.malwareNote", noteZh: "勒索与病毒感染", tone: "amber", icon: ShieldAlertIcon },
  { id: "credential", labelKey: "pb.cat.credential", labelZh: "身份凭据", noteKey: "pb.cat.credentialNote", noteZh: "暴力破解与账号异常", tone: "emerald", icon: KeyRoundIcon },
  { id: "data", labelKey: "pb.cat.data", labelZh: "数据安全", noteKey: "pb.cat.dataNote", noteZh: "外泄与 DLP 告警", tone: "sky", icon: DatabaseZapIcon },
]

export const TEMPLATES: PlaybookTemplate[] = [
  {
    key: 'phishing',
    categoryId: 'email',
    title: '钓鱼邮件处置',
    description: '收到疑似钓鱼邮件告警后的标准处置流程。',
    tags: ['phishing', 'email'],
    estimatedDuration: 30,
    steps: [
      {
        order: 1,
        title: '确认邮件真实性',
        description: '核对发件域名、SPF/DKIM/DMARC、显示名欺骗。',
      },
      {
        order: 2,
        title: '提取 IOC',
        description: '收集发件人、URL、附件哈希、C2 域名。',
      },
      {
        order: 3,
        title: '判定影响范围',
        description: '搜索邮件网关日志,统计收到同邮件的用户。',
      },
      {
        order: 4,
        title: '拦截与清除',
        description: '网关加黑发件人/URL,从收件箱批量撤回邮件。',
      },
      {
        order: 5,
        title: '排查凭据泄露',
        description: '核对是否有用户点击链接或提交凭据,必要时强制改密。',
      },
      {
        order: 6,
        title: '通知与复盘',
        description: '通知受影响用户,记录 IOC 到威胁情报库。',
      },
    ],
  },
  {
    key: 'ransomware',
    categoryId: 'malware',
    title: '勒索软件响应',
    description: '疑似勒索软件加密行为的应急响应。',
    tags: ['ransomware', 'malware'],
    estimatedDuration: 120,
    steps: [
      {
        order: 1,
        title: '隔离受影响主机',
        description: '断网隔离阻止横向扩散,勿关机(保留内存证据)。',
      },
      {
        order: 2,
        title: '固定证据',
        description: '抓取内存镜像、勒索信、加密样本、可疑进程。',
      },
      {
        order: 3,
        title: '确定家族与入口',
        description: '样本比对、勒索信特征,定位初始入侵向量。',
      },
      {
        order: 4,
        title: '阻断 C2 与横向',
        description: '防火墙封禁 C2,禁用被盗账号,重置相关凭据。',
      },
      {
        order: 5,
        title: '评估扩散范围',
        description: 'EDR 全网排查同 IOC,确认其他受害主机。',
      },
      {
        order: 6,
        title: '恢复与重建',
        description: '从离线备份恢复,重装受害主机,验证备份完整性。',
      },
      {
        order: 7,
        title: '根因加固',
        description: '修补入口漏洞,收敛 RDP/VPN 暴露面,强化备份策略。',
      },
      {
        order: 8,
        title: '复盘归档',
        description: '编写事件报告,更新检测规则与响应预案。',
      },
    ],
  },
  {
    key: 'bruteforce',
    categoryId: 'credential',
    title: '暴力破解处置',
    description: '账号暴力破解 / 密码喷洒告警处置。',
    tags: ['bruteforce', 'credential'],
    estimatedDuration: 25,
    steps: [
      {
        order: 1,
        title: '确认攻击特征',
        description: '核对源 IP、失败次数、目标账号、时间分布。',
      },
      {
        order: 2,
        title: '判断是否得手',
        description: '排查是否有成功登录,尤其攻击后的首次成功。',
      },
      {
        order: 3,
        title: '封禁源与锁定账号',
        description: '防火墙封源 IP,锁定 / 强制改密受攻击账号。',
      },
      {
        order: 4,
        title: '加固认证',
        description: '开启 / 强制 MFA,收紧锁定策略,限制暴露面。',
      },
      {
        order: 5,
        title: '溯源与情报',
        description: '记录源 IP 情报,关联是否已知恶意基础设施。',
      },
    ],
  },
  {
    key: 'exfil',
    categoryId: 'data',
    title: '数据外泄处置',
    description: '疑似数据外泄(DLP / 异常外联)告警处置。',
    tags: ['exfiltration', 'dlp'],
    estimatedDuration: 90,
    steps: [
      {
        order: 1,
        title: '确认外泄行为',
        description: '核对外联目标、流量大小、数据类型与敏感级别。',
      },
      {
        order: 2,
        title: '定位涉事主体',
        description: '锁定源主机 / 账号,判断内鬼、失陷主机或误报。',
      },
      {
        order: 3,
        title: '阻断通道',
        description: '封禁外联目标,隔离主机,禁用涉事账号。',
      },
      {
        order: 4,
        title: '评估泄露范围',
        description: '梳理被外传数据的内容、条数、合规影响。',
      },
      {
        order: 5,
        title: '取证固证',
        description: '保存流量、日志、主机镜像,满足追责 / 合规。',
      },
      {
        order: 6,
        title: '合规上报',
        description: '按数据分级与法规要求上报,启动必要对外通知。',
      },
    ],
  },
]

