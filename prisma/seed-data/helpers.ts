// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 共享 seed 工具：日期生成、随机选择、真实 MITRE / CVE / SIGMA 参考数据。
 * 数据来源参考：
 *  - SigmaHQ/sigma 公开规则（命名 / MITRE 映射）
 *  - CISA Known Exploited Vulnerabilities Catalog（真实 CVE）
 *  - MITRE ATT&CK 矩阵（tactic / technique IDs）
 */

export function daysAgo(n: number, hour?: number): Date {
  const d = new Date()
  d.setDate(d.getDate() - n)
  d.setHours(
    hour ?? Math.floor(Math.random() * 14) + 7,
    Math.floor(Math.random() * 60),
    Math.floor(Math.random() * 60),
    0
  )
  return d
}

export function minutesAgo(n: number): Date {
  return new Date(Date.now() - n * 60 * 1000)
}

export function hoursAgo(n: number): Date {
  return new Date(Date.now() - n * 60 * 60 * 1000)
}

export function pick<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)]
}

export function pickN<T>(arr: readonly T[], n: number): T[] {
  const copy = [...arr]
  const out: T[] = []
  for (let i = 0; i < n && copy.length > 0; i++) {
    out.push(copy.splice(Math.floor(Math.random() * copy.length), 1)[0])
  }
  return out
}

export function rand(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min
}

// ============================================================
// 真实 MITRE ATT&CK 战术 / 技术（节选 SOC 高频项）
// ============================================================

export const MITRE_TACTICS = {
  TA0001: 'Initial Access',
  TA0002: 'Execution',
  TA0003: 'Persistence',
  TA0004: 'Privilege Escalation',
  TA0005: 'Defense Evasion',
  TA0006: 'Credential Access',
  TA0007: 'Discovery',
  TA0008: 'Lateral Movement',
  TA0009: 'Collection',
  TA0010: 'Exfiltration',
  TA0011: 'Command and Control',
  TA0040: 'Impact',
} as const

// technique → [tacticId, name]，参考 attack.mitre.org
export const MITRE_TECHNIQUES: Record<string, [keyof typeof MITRE_TACTICS, string]> = {
  'T1566.001': ['TA0001', 'Spearphishing Attachment'],
  'T1566.002': ['TA0001', 'Spearphishing Link'],
  'T1190': ['TA0001', 'Exploit Public-Facing Application'],
  'T1078': ['TA0001', 'Valid Accounts'],
  'T1110': ['TA0006', 'Brute Force'],
  'T1110.001': ['TA0006', 'Password Guessing'],
  'T1110.003': ['TA0006', 'Password Spraying'],
  'T1059.001': ['TA0002', 'PowerShell'],
  'T1059.003': ['TA0002', 'Windows Command Shell'],
  'T1053.005': ['TA0002', 'Scheduled Task'],
  'T1003.001': ['TA0006', 'LSASS Memory'],
  'T1027': ['TA0005', 'Obfuscated Files or Information'],
  'T1071.001': ['TA0011', 'Web Protocols'],
  'T1071.004': ['TA0011', 'DNS'],
  'T1095': ['TA0011', 'Non-Application Layer Protocol'],
  'T1573.001': ['TA0011', 'Symmetric Cryptography'],
  'T1486': ['TA0040', 'Data Encrypted for Impact'],
  'T1496': ['TA0040', 'Resource Hijacking'],
  'T1499': ['TA0040', 'Endpoint Denial of Service'],
  'T1498': ['TA0040', 'Network Denial of Service'],
  'T1041': ['TA0010', 'Exfiltration Over C2 Channel'],
  'T1567.002': ['TA0010', 'Exfiltration to Cloud Storage'],
  'T1021.001': ['TA0008', 'Remote Desktop Protocol'],
  'T1021.002': ['TA0008', 'SMB/Windows Admin Shares'],
  'T1021.006': ['TA0008', 'Windows Remote Management'],
  'T1505.003': ['TA0003', 'Web Shell'],
  'T1136.001': ['TA0003', 'Local Account'],
  'T1098': ['TA0003', 'Account Manipulation'],
  'T1543.003': ['TA0003', 'Windows Service'],
  'T1068': ['TA0004', 'Exploitation for Privilege Escalation'],
  'T1547.001': ['TA0003', 'Registry Run Keys'],
  'T1135': ['TA0007', 'Network Share Discovery'],
  'T1018': ['TA0007', 'Remote System Discovery'],
  'T1046': ['TA0007', 'Network Service Discovery'],
  'T1005': ['TA0009', 'Data from Local System'],
  'T1119': ['TA0009', 'Automated Collection'],
  'T1485': ['TA0040', 'Data Destruction'],
}

// ============================================================
// 真实 CVE（来自 CISA KEV / NVD），用于工单和告警
// ============================================================

export const REAL_CVES = [
  {
    id: 'CVE-2024-21683',
    title: 'Atlassian Confluence 远程代码执行',
    product: 'Confluence Data Center / Server',
    cvss: 8.3,
    description:
      '需要登录权限的 RCE 漏洞，攻击者可在 "Configure Code Macro" 配置中上传恶意 JAR，导致服务器执行任意代码。受影响版本：8.5.0–8.5.8、8.6.0–8.9.1。建议立即升级到 8.9.4+ 或 8.5.9+。',
    affectedVersions: ['8.5.0-8.5.8', '8.6.0-8.9.1'],
  },
  {
    id: 'CVE-2025-7775',
    title: 'Citrix NetScaler ADC/Gateway 内存溢出',
    product: 'Citrix NetScaler ADC, Citrix Gateway',
    cvss: 9.2,
    description:
      '关键内存溢出漏洞，未授权攻击者可触发 RCE 或拒绝服务（DoS）。已被野外利用，CISA 紧急要求修补。受影响：13.1 < 13.1-58.32、14.1 < 14.1-47.46。',
    affectedVersions: ['13.1<13.1-58.32', '14.1<14.1-47.46'],
  },
  {
    id: 'CVE-2025-25256',
    title: 'Fortinet FortiSIEM 预认证命令注入',
    product: 'Fortinet FortiSIEM',
    cvss: 9.8,
    description:
      'FortiSIEM 5.4.x 至 7.3.1 版本存在预认证命令注入漏洞，攻击者可未授权在 SIEM 主机执行任意命令。讽刺的是攻击目标本身就是 SIEM 平台，影响极大。',
    affectedVersions: ['5.4.x', '6.1.x-7.3.1'],
  },
  {
    id: 'CVE-2025-53786',
    title: 'Microsoft Exchange 混合配置权限提升',
    product: 'Microsoft Exchange Server (Hybrid)',
    cvss: 8.0,
    description:
      'Exchange 混合部署中，已认证攻击者可横向移动至 Microsoft 365 Exchange Online。利用条件包括获得 Exchange 管理权限。',
    affectedVersions: ['Exchange 2016/2019 Hybrid'],
  },
  {
    id: 'CVE-2025-20337',
    title: 'Cisco ISE 未授权远程代码执行',
    product: 'Cisco Identity Services Engine',
    cvss: 9.9,
    description:
      'Cisco ISE 未授权 RCE，攻击者可植入定制 Web Shell。已观察到在野利用。',
    affectedVersions: ['3.0-3.3'],
  },
  {
    id: 'CVE-2024-3094',
    title: 'XZ Utils 后门（liblzma）',
    product: 'xz-utils, liblzma',
    cvss: 10.0,
    description:
      '供应链攻击。XZ Utils 5.6.0 / 5.6.1 被植入后门代码，影响 OpenSSH 通过 systemd 链接 liblzma 的发行版（Debian sid、Fedora 40/Rawhide）。',
    affectedVersions: ['5.6.0', '5.6.1'],
  },
]

// ============================================================
// 真实 Sigma 风格的检测规则名称（用于 alert.ruleName）
// ============================================================

export const SIGMA_RULES = [
  { id: 'win-process-mimikatz', name: 'Mimikatz Command Line Detection', mitre: ['T1003.001'], severity: 'CRITICAL' },
  { id: 'net-dns-cobaltstrike', name: 'Cobalt Strike DNS Beaconing', mitre: ['T1071.004', 'T1095'], severity: 'CRITICAL' },
  { id: 'win-ransomware-encryption', name: 'Mass File Encryption Behavior', mitre: ['T1486'], severity: 'CRITICAL' },
  { id: 'win-process-powershell-obfuscation', name: 'Obfuscated PowerShell Invocation', mitre: ['T1059.001', 'T1027'], severity: 'HIGH' },
  { id: 'win-lateral-psexec', name: 'PsExec Service Installation', mitre: ['T1021.002', 'T1543.003'], severity: 'HIGH' },
  { id: 'web-shell-upload', name: 'Web Shell Upload Detection', mitre: ['T1505.003'], severity: 'HIGH' },
  { id: 'lin-ssh-bruteforce', name: 'SSH Brute Force Attempt', mitre: ['T1110.001'], severity: 'MEDIUM' },
  { id: 'net-dns-dga', name: 'DGA Domain DNS Query', mitre: ['T1071.004'], severity: 'MEDIUM' },
  { id: 'auth-failed-login-burst', name: 'Burst of Failed Logins', mitre: ['T1110.003'], severity: 'MEDIUM' },
  { id: 'db-after-hours-access', name: 'Off-Hours Database Access', mitre: ['T1078'], severity: 'MEDIUM' },
  { id: 'fim-critical-file-change', name: 'Critical File Integrity Change', mitre: ['T1565.001'], severity: 'MEDIUM' },
  { id: 'net-port-scan', name: 'Network Port Scan Detected', mitre: ['T1046'], severity: 'MEDIUM' },
  { id: 'auth-account-locked', name: 'User Account Locked Out', mitre: ['T1110'], severity: 'LOW' },
  { id: 'vpn-impossible-travel', name: 'VPN Impossible Travel', mitre: ['T1078'], severity: 'LOW' },
  { id: 'cert-expiring', name: 'TLS Certificate Expiring', mitre: [], severity: 'LOW' },
  { id: 'agent-heartbeat-lost', name: 'EDR Agent Heartbeat Lost', mitre: [], severity: 'LOW' },
  { id: 'fw-rule-modified', name: 'Firewall Rule Modified', mitre: [], severity: 'INFO' },
  { id: 'asset-new-device', name: 'New Device Joined Network', mitre: [], severity: 'INFO' },
  { id: 'iam-privilege-changed', name: 'User Privilege Changed', mitre: ['T1098'], severity: 'INFO' },
  { id: 'patch-deployed', name: 'System Patch Applied', mitre: [], severity: 'INFO' },
  { id: 'win-lsass-dump', name: 'LSASS Memory Dump Attempt', mitre: ['T1003.001'], severity: 'CRITICAL' },
  { id: 'cloud-s3-public-bucket', name: 'S3 Bucket Public Exposure', mitre: ['T1530'], severity: 'HIGH' },
  { id: 'cloud-iam-key-exposed', name: 'IAM Access Key Leaked on GitHub', mitre: ['T1552.004'], severity: 'CRITICAL' },
  { id: 'win-scheduled-task', name: 'Suspicious Scheduled Task Created', mitre: ['T1053.005'], severity: 'HIGH' },
  { id: 'win-rdp-bruteforce', name: 'RDP Brute Force Attempt', mitre: ['T1021.001', 'T1110'], severity: 'HIGH' },
  { id: 'win-defender-disabled', name: 'Windows Defender Disabled', mitre: ['T1562.001'], severity: 'HIGH' },
  { id: 'data-large-egress', name: 'Abnormal Data Egress Volume', mitre: ['T1041'], severity: 'HIGH' },
  { id: 'mail-phishing-detected', name: 'Phishing Email with Malicious Attachment', mitre: ['T1566.001'], severity: 'HIGH' },
  { id: 'web-sql-injection', name: 'SQL Injection Attempt Blocked', mitre: ['T1190'], severity: 'MEDIUM' },
  { id: 'web-xss-attempt', name: 'XSS Attack Pattern Detected', mitre: ['T1189'], severity: 'MEDIUM' },
] as const

// ============================================================
// 真实化的内网网段、主机名、用户名
// ============================================================

export const INTERNAL_HOSTS = [
  { hostname: 'web-prod-01', ip: '10.0.1.15', os: 'Ubuntu 22.04', role: 'Web Server' },
  { hostname: 'web-prod-02', ip: '10.0.1.16', os: 'Ubuntu 22.04', role: 'Web Server' },
  { hostname: 'web-prod-03', ip: '10.0.1.17', os: 'Ubuntu 22.04', role: 'Web Server' },
  { hostname: 'db-mysql-01', ip: '10.0.2.10', os: 'CentOS 7.9', role: 'Database' },
  { hostname: 'db-mysql-02', ip: '10.0.2.11', os: 'CentOS 7.9', role: 'Database (Replica)' },
  { hostname: 'db-redis-01', ip: '10.0.2.20', os: 'Ubuntu 22.04', role: 'Cache' },
  { hostname: 'app-api-01', ip: '10.0.1.30', os: 'Ubuntu 22.04', role: 'API Gateway' },
  { hostname: 'app-api-02', ip: '10.0.1.31', os: 'Ubuntu 22.04', role: 'API Gateway' },
  { hostname: 'mail-relay-01', ip: '10.0.3.10', os: 'Debian 12', role: 'Mail Relay' },
  { hostname: 'dns-int-01', ip: '10.0.0.53', os: 'Debian 12', role: 'Internal DNS' },
  { hostname: 'jumpbox-01', ip: '10.0.0.100', os: 'Ubuntu 22.04', role: 'Bastion Host' },
  { hostname: 'gitlab-01', ip: '10.0.4.10', os: 'Ubuntu 22.04', role: 'GitLab CE' },
  { hostname: 'jenkins-01', ip: '10.0.4.20', os: 'Ubuntu 22.04', role: 'CI/CD' },
  { hostname: 'k8s-master-01', ip: '10.0.5.10', os: 'Ubuntu 22.04', role: 'K8s Master' },
  { hostname: 'k8s-worker-03', ip: '10.0.5.23', os: 'Ubuntu 22.04', role: 'K8s Worker' },
  { hostname: 'workstation-dev-018', ip: '10.0.10.18', os: 'Windows 11 Pro', role: 'Developer Workstation' },
  { hostname: 'workstation-fin-007', ip: '10.0.11.7', os: 'Windows 11 Pro', role: 'Finance Workstation' },
  { hostname: 'workstation-hr-003', ip: '10.0.12.3', os: 'Windows 11 Pro', role: 'HR Workstation' },
  { hostname: 'fw-edge-01', ip: '10.0.0.1', os: 'FortiOS 7.4', role: 'Edge Firewall' },
  { hostname: 'vpn-gw-01', ip: '10.0.0.2', os: 'FortiOS 7.4', role: 'VPN Gateway' },
]

export const INTERNAL_USERNAMES = [
  'zhang.ming', 'li.hua', 'wang.wei', 'chen.an', 'liu.fang',
  'zhao.lei', 'sun.yu', 'zhou.jie', 'wu.bin', 'zheng.xin',
  'svc_backup', 'svc_monitor', 'svc_jenkins', 'svc_ldap',
  'admin', 'root', 'sysadmin', 'dba_admin',
]

// 演示用的「恶意 IP」。只用 RFC 5737 文档保留段：真实公网地址会易主，演示数据不能说它恶意。
export const MALICIOUS_IPS = [
  { ip: '198.51.100.42', country: 'DE', tags: ['tor-exit-node'] },
  { ip: '198.51.100.233', country: 'NL', tags: ['c2', 'cobalt-strike'] },
  { ip: '203.0.113.77', country: 'CN', tags: ['scanner', 'brute-force'] },
  { ip: '203.0.113.157', country: 'RU', tags: ['malware-distribution'] },
  { ip: '198.51.100.18', country: 'RU', tags: ['phishing'] },
  { ip: '198.51.100.55', country: 'NL', tags: ['c2'] },
  { ip: '203.0.113.189', country: 'US', tags: ['vps-abuse'] },
  { ip: '203.0.113.141', country: 'LT', tags: ['scanner'] },
  { ip: '198.51.100.135', country: 'RU', tags: ['exploit-attempt'] },
  { ip: '203.0.113.236', country: 'US', tags: ['c2'] },
]

// ============================================================
// 中文姓名生成（用于 audit log 等 actor）
// ============================================================

const SURNAMES = ['张', '李', '王', '刘', '陈', '杨', '黄', '赵', '吴', '周', '徐', '孙', '马', '朱', '胡', '郭']
const GIVEN_NAMES = ['伟', '芳', '娜', '敏', '静', '丽', '强', '磊', '军', '洋', '勇', '艳', '杰', '娟', '涛', '明', '超', '秀英', '霞', '平', '刚', '桂英']

export function randomChineseName(): string {
  return pick(SURNAMES) + pick(GIVEN_NAMES)
}

// ============================================================
// 文件 hash 生成（用于 IoC，模拟 SHA-256）
// ============================================================

export function fakeSha256(): string {
  const hex = '0123456789abcdef'
  let h = ''
  for (let i = 0; i < 64; i++) h += hex[Math.floor(Math.random() * 16)]
  return h
}

export function fakeMd5(): string {
  const hex = '0123456789abcdef'
  let h = ''
  for (let i = 0; i < 32; i++) h += hex[Math.floor(Math.random() * 16)]
  return h
}
