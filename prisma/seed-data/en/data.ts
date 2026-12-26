// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 英文演示数据集（纯数据，不含任何 prisma 写入）。
 *
 * why 独立一份而不是给现有 seed 加第二列文案：现有 SEED_SAMPLES 那批是中国语境的
 * 安全事件散文，逐条直译得到的是译痕明显、场景仍然错位的数据集，而且双语化会让
 * seed 体积翻倍。海外 trial 需要的是贴合英文语境的场景，不是中文场景的译文。
 *
 * 覆盖范围：7 个工单状态、4 个优先级、4 个来源、6 个告警状态、
 * 3 个 SIEM 平台的 rawPayload 结构。写入逻辑在 prisma/seed-en.ts。
 */

export const TENANT_ID = 'en-demo-tenant'
export const GROUPS = {
  triage: 'soc-triage',
  investigation: 'soc-investigation',
  threatHunting: 'threat-hunting',
  cloudSec: 'cloud-security',
} as const

// ============================================================
// 人员
// ============================================================

export const USERS = [
  { username: 'admin', email: 'admin@northwind.demo', name: 'Dana Whitfield', role: 'OPS_ADMIN', groups: [], skills: [] },
  { username: 'm.reyes', email: 'reyes@northwind.demo', name: 'Marisol Reyes', role: 'SOC_MANAGER', groups: [GROUPS.triage], skills: [] },
  { username: 'j.okafor', email: 'okafor@northwind.demo', name: 'Jide Okafor (L1)', role: 'L1_ANALYST', groups: [GROUPS.triage], skills: ['triage', 'phishing'] },
  { username: 'p.novak', email: 'novak@northwind.demo', name: 'Petra Novak (L1)', role: 'L1_ANALYST', groups: [GROUPS.triage], skills: ['triage', 'phishing'] },
  { username: 's.iyer', email: 'iyer@northwind.demo', name: 'Sanjay Iyer (L2)', role: 'L2_ANALYST', groups: [GROUPS.investigation], skills: ['forensics', 'malware', 'network'] },
  { username: 'e.lindqvist', email: 'lindqvist@northwind.demo', name: 'Elin Lindqvist (L2)', role: 'L2_ANALYST', groups: [GROUPS.investigation, GROUPS.cloudSec], skills: ['aws', 'iam', 'network'] },
  { username: 'r.castellanos', email: 'castellanos@northwind.demo', name: 'Rafael Castellanos (L3)', role: 'L3_EXPERT', groups: [GROUPS.threatHunting], skills: ['threat-hunting', 'reverse-engineering'] },
  { username: 'contoso.contact', email: 'security@contoso-retail.demo', name: 'Alice Brennan (Contoso Retail)', role: 'CUSTOMER_USER', groups: [], skills: [] },
] as const

export const USER_GROUPS = [
  { name: GROUPS.triage, description: 'First-line triage. Owns the NEW queue and initial classification.', escalationLevel: 1, skills: ['triage', 'phishing', 'edr'], maxWip: 12 },
  { name: GROUPS.investigation, description: 'Deep investigation and containment for confirmed incidents.', escalationLevel: 2, skills: ['forensics', 'malware', 'network'], maxWip: 8 },
  { name: GROUPS.threatHunting, description: 'Proactive hunting, adversary emulation, and L3 escalations.', escalationLevel: 3, skills: ['threat-hunting', 'reverse-engineering', 'detection-engineering'], maxWip: 5 },
  { name: GROUPS.cloudSec, description: 'AWS and Azure posture, IAM reviews, and cloud incident response.', escalationLevel: 2, skills: ['aws', 'azure', 'iam', 'kubernetes'], maxWip: 6 },
]

// ============================================================
// 基础设施（供告警 IOC、资产台账与工单描述共用，保持前后一致）
// ============================================================

export const HOSTS = [
  { hostname: 'NW-DC-01', ip: '10.20.4.10', os: 'Windows Server 2022', role: 'Domain controller' },
  { hostname: 'NW-DC-02', ip: '10.20.4.11', os: 'Windows Server 2022', role: 'Domain controller' },
  { hostname: 'nw-web-prod-03', ip: '10.20.12.33', os: 'Ubuntu 22.04 LTS', role: 'Public web frontend' },
  { hostname: 'nw-web-prod-04', ip: '10.20.12.34', os: 'Ubuntu 22.04 LTS', role: 'Public web frontend' },
  { hostname: 'nw-db-prod-01', ip: '10.20.20.15', os: 'Ubuntu 22.04 LTS', role: 'PostgreSQL primary' },
  { hostname: 'nw-vpn-gw-01', ip: '10.20.1.5', os: 'FortiOS 7.4', role: 'Remote access VPN' },
  { hostname: 'nw-fw-edge-01', ip: '10.20.1.1', os: 'PAN-OS 11.1', role: 'Perimeter firewall' },
  { hostname: 'LT-ENG-2291', ip: '10.20.60.91', os: 'Windows 11 Pro', role: 'Engineering laptop' },
  { hostname: 'LT-FIN-1043', ip: '10.20.62.43', os: 'Windows 11 Pro', role: 'Finance laptop' },
  { hostname: 'nw-jump-01', ip: '10.20.2.20', os: 'Windows Server 2022', role: 'Admin jump host' },
] as const

export const STAFF_ACCOUNTS = [
  'd.whitfield', 'm.reyes', 'j.okafor', 'p.novak', 's.iyer',
  'e.lindqvist', 'r.castellanos', 'k.oyelaran', 't.bergstrom', 'svc_backup',
] as const

/** 公开威胁情报里常见的演示用恶意基础设施段，避免误伤真实归属地址 */
export const HOSTILE_IPS = [
  { ip: '198.51.100.24', note: 'Cobalt Strike team server (OSINT)' },
  { ip: '198.51.100.77', note: 'Credential phishing landing page' },
  { ip: '203.0.113.19', note: 'Known credential-stuffing source' },
  { ip: '203.0.113.140', note: 'Mining pool proxy' },
  { ip: '192.0.2.66', note: 'Data staging endpoint' },
] as const

// ============================================================
// 工单：覆盖 7 个状态、4 个优先级、4 个来源
// ============================================================

export interface EnTicket {
  seq: number
  title: string
  description: string
  priority: 'P1' | 'P2' | 'P3' | 'P4'
  source: 'SIEM' | 'API' | 'MANUAL' | 'CUSTOMER'
  status: 'NEW' | 'TRIAGE' | 'IN_PROGRESS' | 'PENDING' | 'RESOLVED' | 'CLOSED' | 'REOPENED'
  category: string
  subcategory: string
  tags: string[]
  assignee: string | null
  createdBy: string
  currentLevel: 'L1' | 'L2' | 'L3'
  group: string
  createdDaysAgo: number
  assetHostnames?: string[]
  customerName?: string
  /** 内部备注与对外回复混排，isInternal 决定报单人能不能看到 */
  comments?: { author: string; body: string; internal?: boolean; hoursAfter: number }[]
  timeline?: { action: string; description: string; by: string; hoursAfter: number; automatic?: boolean }[]
  /** 模拟 AI 分析结果（Markdown），与中文种子 tickets-enrich 的 aiSummary 同格式 */
  aiSummary?: string
}

export const TICKETS: EnTicket[] = [
  {
    seq: 1,
    title: 'Cobalt Strike beacon traffic from two production web servers',
    description:
      'Network detection flagged sustained HTTPS beaconing from nw-web-prod-03 (10.20.12.33) and nw-web-prod-04 (10.20.12.34) to 198.51.100.24 between 02:10 and 04:40 UTC. Interval is 60 seconds with a 12 percent jitter, which matches the default Cobalt Strike malleable profile.\n\nBoth hosts sit behind the public load balancer and run the customer portal. JA3 hash matches an entry in our threat intel feed. EDR is installed on both hosts but did not raise a detection, which suggests the implant is running in memory only.\n\nImmediate goals:\n1. Confirm the implant and capture a memory image before rebooting anything.\n2. Determine the initial access vector. The last deploy to these hosts was six days ago.\n3. Check whether the beacon reached the database tier at 10.20.20.15.',
    priority: 'P1',
    source: 'SIEM',
    status: 'IN_PROGRESS',
    category: 'Malicious Communication',
    subcategory: 'C2 Beacon',
    tags: ['c2', 'cobalt-strike', 'production', 'memory-resident'],
    assignee: 's.iyer',
    createdBy: 'admin',
    currentLevel: 'L2',
    group: GROUPS.investigation,
    createdDaysAgo: 1,
    aiSummary:
      '**Verdict**: confirmed compromise. Beaconing from nw-web-prod-03 and nw-web-prod-04 to 198.51.100.24 runs at a 60 s interval with 12% jitter, the default Cobalt Strike profile, and the JA3 hash matches a threat intel entry.\n\n**Likely entry point**: a POST to /api/v2/upload from 198.51.100.77 one hour before the first beacon.\n\n**MITRE ATT&CK**: T1190 (Exploit Public-Facing Application), T1071.001 (Web Protocols), T1055 (Process Injection)\n\n**Recommended steps**:\n1. Keep the memory images; isolate both hosts once the load balancer drains them\n2. Block 198.51.100.24 and 198.51.100.77 at the edge\n3. Hunt for the same JA3 hash and beacon interval across all egress\n4. Review outbound flows from the database subnet 10.20.20.0/24',
    assetHostnames: ['nw-web-prod-03', 'nw-web-prod-04'],
    comments: [
      { author: 's.iyer', hoursAfter: 1, body: 'Memory captured from both hosts with WinPmem equivalent (LiME) before any reboot. Images are on the forensic share, hashes recorded in the case notes. Holding off on isolation until we know whether the load balancer will fail over cleanly.' },
      { author: 's.iyer', hoursAfter: 3, body: 'Volatility run on nw-web-prod-03 shows an injected thread in the nginx worker process with RWX permissions. Extracted the config block, the sleep and jitter values match what the network side reported. This is a confirmed implant, not a false positive.', internal: true },
      { author: 'r.castellanos', hoursAfter: 5, body: 'Pulled the last 30 days of access logs. There is a POST to /api/v2/upload from 198.51.100.77 six days ago that returned 200 with a 14 KB body, one hour before the first beacon. That is our likely entry point. Opening a separate ticket for the upload endpoint.', internal: true },
      { author: 's.iyer', hoursAfter: 7, body: 'No lateral movement to the database tier so far. No new logons for svc_backup, no unusual queries in pg_stat_statements. Continuing to review outbound flows from the DB subnet.' },
    ],
    timeline: [
      { action: 'ASSIGNED', description: 'Auto-assigned to Sanjay Iyer (L2) by rule "P1 incidents to investigation"', by: 'system', hoursAfter: 0, automatic: true },
      { action: 'STATUS_CHANGED', description: 'Status changed from NEW to TRIAGE', by: 'j.okafor', hoursAfter: 0 },
      { action: 'STATUS_CHANGED', description: 'Status changed from TRIAGE to IN_PROGRESS', by: 's.iyer', hoursAfter: 1 },
      { action: 'ESCALATED', description: 'Escalated to L3 for malware analysis support', by: 's.iyer', hoursAfter: 4 },
    ],
  },
  {
    seq: 2,
    title: 'Unauthenticated file upload endpoint exposed on customer portal',
    description:
      'Follow-up from the beacon investigation. /api/v2/upload accepts multipart uploads without an authentication check when the X-Legacy-Client header is present. The header was added in a 2024 compatibility shim and never removed.\n\nAny file type is accepted and the destination directory is served by nginx, so an uploaded .php or .jsp file is directly reachable. This is almost certainly how the implant landed.\n\nMitigation applied at the edge already (WAF rule blocking the header). Permanent fix requires a code change and a release.',
    priority: 'P1',
    source: 'MANUAL',
    status: 'TRIAGE',
    category: 'Application Security',
    subcategory: 'Broken Authentication',
    tags: ['appsec', 'rce', 'customer-portal', 'waf-mitigated'],
    assignee: 'r.castellanos',
    createdBy: 'r.castellanos',
    currentLevel: 'L3',
    group: GROUPS.threatHunting,
    createdDaysAgo: 1,
    aiSummary:
      '**Verdict**: critical, exploitable without credentials. Any request carrying X-Legacy-Client skips the authentication check, and uploaded files are served directly by nginx.\n\n**Exposure**: the customer portal on the public load balancer. The WAF rule blocks the header today, but a bypass puts the endpoint back in reach.\n\n**MITRE ATT&CK**: T1190 (Exploit Public-Facing Application), T1505.003 (Web Shell)\n\n**Recommended steps**:\n1. Remove the compatibility shim and ship a hotfix release\n2. Serve the upload directory as static content with script execution disabled\n3. Sweep the upload directory for .php and .jsp files written in the last 30 days',
    assetHostnames: ['nw-web-prod-03'],
    comments: [
      { author: 'r.castellanos', hoursAfter: 1, body: 'WAF rule 900420 deployed to block requests carrying X-Legacy-Client. Verified with curl from an external host, returns 403. This is a stopgap, the header check needs to come out of the code.' },
      { author: 'm.reyes', hoursAfter: 2, body: 'Engineering has this in the Friday release. I asked for a backport to the current release branch instead so we are not carrying the WAF rule for two weeks.', internal: true },
    ],
  },
  {
    seq: 3,
    title: 'Public S3 bucket exposing customer identity documents',
    description:
      'Cloud posture scan flagged s3://northwind-kyc-uploads with a bucket policy granting s3:GetObject to Principal "*". The bucket holds scanned identity documents submitted through the onboarding flow, approximately 8,400 objects.\n\nPublic access was revoked within four minutes of the alert. CloudTrail shows the policy was changed 31 hours earlier by an automation role during a Terraform apply. The module in question had public_access_block removed in a recent refactor.\n\nOpen questions for legal and privacy:\n- CloudFront and S3 access logs show 26 GET requests from three non-corporate IPs during the exposure window.\n- Under GDPR Article 33 the 72-hour clock started at detection. Waiting on privacy counsel for the notification decision.',
    priority: 'P1',
    source: 'API',
    status: 'PENDING',
    category: 'Data Exposure',
    subcategory: 'Cloud Misconfiguration',
    tags: ['aws', 's3', 'gdpr', 'privacy', 'terraform'],
    assignee: 'e.lindqvist',
    createdBy: 'admin',
    currentLevel: 'L2',
    group: GROUPS.cloudSec,
    createdDaysAgo: 3,
    aiSummary:
      '**Verdict**: data exposure confirmed. The bucket policy grants s3:GetObject to everyone and holds scanned identity documents.\n\n**Impact**: personal data of customers in scope of GDPR breach notification; the 72-hour clock starts when the exposure was confirmed.\n\n**Recommended steps**:\n1. Enable Block Public Access on the bucket and the account\n2. Pull S3 server access logs to list every object read from outside the organisation\n3. Hand the object list to the DPO for the notification decision',
    assetHostnames: [],
    comments: [
      { author: 'e.lindqvist', hoursAfter: 0.2, body: 'Public access blocked at the bucket and account level. Confirmed with aws s3api get-public-access-block, all four flags are true.' },
      { author: 'e.lindqvist', hoursAfter: 6, body: 'Correlated the 26 GETs. Twenty are from a single cloud provider range and look like automated scanning, they requested only the bucket root and one object. Six requests from two residential ranges retrieved distinct object keys. Those six are the ones that matter.', internal: true },
      { author: 'm.reyes', hoursAfter: 20, body: 'Privacy counsel is drafting the assessment. Ticket is on hold pending their decision so the SLA clock is paused. Do not close this before we have the notification outcome in writing.', internal: true },
    ],
    timeline: [
      { action: 'STATUS_CHANGED', description: 'Status changed from IN_PROGRESS to PENDING (awaiting privacy counsel)', by: 'm.reyes', hoursAfter: 20 },
    ],
  },
  {
    seq: 4,
    title: 'CVE-2025-7775 Citrix NetScaler memory overflow, five instances affected',
    description:
      'Vulnerability feed reports CVE-2025-7775 (CVSS 9.2), a memory overflow in NetScaler ADC and Gateway allowing unauthenticated RCE or denial of service. Listed in the CISA KEV catalog with active exploitation reported.\n\nAffected: 13.1 before 13.1-58.32 and 14.1 before 14.1-47.46. Our asset inventory identifies five instances, four of them internet-facing.\n\nVendor patch links have been distributed to the platform team. Target is full remediation within six days. Mitigations are not available for this CVE, upgrade is the only path.',
    priority: 'P2',
    source: 'API',
    status: 'IN_PROGRESS',
    category: 'Vulnerability Management',
    subcategory: 'CVE',
    tags: ['CVE-2025-7775', 'netscaler', 'cisa-kev', 'exploited-in-the-wild'],
    assignee: 'r.castellanos',
    createdBy: 'admin',
    currentLevel: 'L3',
    group: GROUPS.threatHunting,
    createdDaysAgo: 2,
    aiSummary:
      '**Verdict**: high risk. CVE-2025-7775 is exploited in the wild, and all five NetScaler instances run an affected build with a Gateway virtual server configured.\n\n**MITRE ATT&CK**: T1190 (Exploit Public-Facing Application)\n\n**Recommended steps**:\n1. Upgrade to the fixed build, the two internet-facing instances first\n2. Before upgrading, check each appliance for web shells and unexpected cron entries\n3. Kill active ICA and PCoIP sessions after the upgrade',
    assetHostnames: ['nw-fw-edge-01'],
    comments: [
      { author: 'r.castellanos', hoursAfter: 2, body: 'Two of the four internet-facing instances are already on 14.1-47.46. The remaining two are on 13.1-55.x and need a maintenance window. The internal instance can be done during business hours.' },
      { author: 'r.castellanos', hoursAfter: 26, body: 'Ran the vendor IOC check script on all five before patching. No signs of prior compromise: no unexpected files under /var/vpn, no unknown crontab entries, config checksums match the last known-good backup.', internal: true },
    ],
  },
  {
    seq: 5,
    title: 'Credential stuffing against the remote access VPN',
    description:
      'FortiGate logs show 4,180 failed authentications against nw-vpn-gw-01 over 38 minutes, sourced from 203.0.113.19 and 41 other addresses in the same ASN. Usernames follow firstinitial.lastname, matching the format published on our careers page.\n\nTwo accounts reached the lockout threshold. No successful authentication observed from any of the source addresses.\n\nThe source ASN is now blocked at the edge. Password reset forced on the two locked accounts as a precaution.',
    priority: 'P2',
    source: 'SIEM',
    status: 'RESOLVED',
    category: 'Credential Attack',
    subcategory: 'Credential Stuffing',
    tags: ['vpn', 'credential-stuffing', 'brute-force', 'fortinet'],
    assignee: 'p.novak',
    createdBy: 'admin',
    currentLevel: 'L1',
    group: GROUPS.triage,
    createdDaysAgo: 9,
    assetHostnames: ['nw-vpn-gw-01'],
    comments: [
      { author: 'p.novak', hoursAfter: 1, body: 'Cross-checked every attempted username against the last known breach corpus. 62 percent appear in a 2024 third-party breach, which is consistent with a list-based attack rather than targeted reconnaissance.' },
      { author: 'p.novak', hoursAfter: 3, body: 'MFA was enforced on all VPN accounts in March, so a correct password alone would not have granted access. Confirmed no MFA push approvals during the window either, so no push-fatigue attempt.' },
      { author: 'm.reyes', hoursAfter: 5, body: 'Resolving. Follow-up item to reduce the account lockout threshold from 10 to 5 is tracked separately with the identity team.', internal: true },
    ],
    timeline: [
      { action: 'STATUS_CHANGED', description: 'Status changed from IN_PROGRESS to RESOLVED', by: 'p.novak', hoursAfter: 5 },
    ],
  },
  {
    seq: 6,
    title: 'Departing engineer copied 14 GB to personal cloud storage',
    description:
      'DLP flagged uploads from LT-ENG-2291 to a personal Dropbox account totalling 14.2 GB over four days. The user submitted their resignation eleven days ago and their last day is next Friday.\n\nContent classification on the intercepted samples shows source code from the pricing engine repository and two spreadsheets tagged Confidential.\n\nHR and Legal are engaged. Handling this as an HR-led matter with security providing evidence, not as a unilateral security action.',
    priority: 'P2',
    source: 'SIEM',
    status: 'IN_PROGRESS',
    category: 'Insider Risk',
    subcategory: 'Data Exfiltration',
    tags: ['insider', 'dlp', 'hr-involved', 'legal-hold'],
    assignee: 'e.lindqvist',
    createdBy: 'm.reyes',
    currentLevel: 'L2',
    group: GROUPS.investigation,
    createdDaysAgo: 4,
    assetHostnames: ['LT-ENG-2291'],
    comments: [
      { author: 'e.lindqvist', hoursAfter: 2, body: 'Legal hold placed on the mailbox and the endpoint. No remote wipe and no account disable until HR completes their process, otherwise we destroy evidence and tip off the user.', internal: true },
      { author: 'm.reyes', hoursAfter: 8, body: 'HR meeting scheduled for Thursday. Security attends as a technical witness only. Prepared a one-page evidence summary with timestamps, file counts, and hashes.', internal: true },
    ],
  },
  {
    seq: 7,
    title: 'Cryptominer on an engineering laptop after unsigned tool install',
    description:
      'EDR detected xmrig running on LT-ENG-2291 with sustained CPU above 90 percent. Parent process traces back to an installer downloaded from a GitHub fork of a legitimate profiling tool.\n\nHost isolated from the network through EDR. The user confirms downloading the tool because the official build did not support their CPU architecture.\n\nNo credential access observed. Checking whether the same installer reached other engineering machines.',
    priority: 'P3',
    source: 'SIEM',
    status: 'IN_PROGRESS',
    category: 'Malware',
    subcategory: 'Cryptominer',
    tags: ['cryptominer', 'edr', 'endpoint', 'supply-chain'],
    assignee: 'j.okafor',
    createdBy: 'j.okafor',
    currentLevel: 'L1',
    group: GROUPS.triage,
    createdDaysAgo: 5,
    assetHostnames: ['LT-ENG-2291'],
    comments: [
      { author: 'j.okafor', hoursAfter: 1, body: 'Hash of the installer submitted to the sandbox. It drops xmrig plus a scheduled task for persistence. No credential theft module, no C2 beyond the mining pool at 203.0.113.140.' },
      { author: 'j.okafor', hoursAfter: 4, body: 'Searched the EDR fleet for the installer hash and the scheduled task name. One other hit on a machine in the same team, already contained. Reimaging both.' },
    ],
  },
  {
    seq: 8,
    title: 'Suspicious OAuth application granted mailbox read consent',
    description:
      'Microsoft 365 audit log shows a user granted consent to a third-party application named "Invoice Sync Pro" requesting Mail.Read and offline_access. The publisher is unverified and the app was registered eleven days ago.\n\nThis pattern matches consent phishing. The user reports arriving at the consent screen through a link in an email about an overdue invoice.\n\nNeed to determine whether the app pulled any mail before we revoke it.',
    priority: 'P3',
    source: 'API',
    status: 'NEW',
    category: 'Identity',
    subcategory: 'Consent Phishing',
    tags: ['m365', 'oauth', 'consent-phishing', 'unverified-publisher'],
    assignee: null,
    createdBy: 'admin',
    currentLevel: 'L1',
    group: GROUPS.triage,
    createdDaysAgo: 0,
    assetHostnames: [],
  },
  {
    seq: 9,
    title: 'Volumetric DDoS against the public website',
    description:
      'Public site was intermittently unavailable for 41 minutes. Traffic peaked at 62 Gbps, a mix of UDP reflection and HTTP GET flood against /search, which is the most expensive endpoint we expose.\n\nCDN scrubbing absorbed most of the volume. Origin saw elevated load because the HTTP flood used valid TLS sessions and realistic user agents.\n\nResolved after the CDN provider tightened rate limiting on /search and we enabled the JavaScript challenge for that path.',
    priority: 'P1',
    source: 'SIEM',
    status: 'CLOSED',
    category: 'Availability',
    subcategory: 'DDoS',
    tags: ['ddos', 'cdn', 'availability', 'public-site'],
    assignee: 'r.castellanos',
    createdBy: 'admin',
    currentLevel: 'L3',
    group: GROUPS.threatHunting,
    createdDaysAgo: 18,
    assetHostnames: ['nw-web-prod-03', 'nw-web-prod-04'],
    comments: [
      { author: 'r.castellanos', hoursAfter: 1, body: 'CDN rate limit on /search reduced from 120 to 20 requests per minute per IP, JavaScript challenge enabled for that path only. Origin load back to baseline within six minutes.' },
      { author: 'r.castellanos', hoursAfter: 30, body: 'Post-incident review complete. Two actions carried into the backlog: cache /search results for anonymous users, and add a synthetic check that alerts on origin latency rather than only on availability.', internal: true },
    ],
    timeline: [
      { action: 'STATUS_CHANGED', description: 'Status changed from RESOLVED to CLOSED after post-incident review', by: 'm.reyes', hoursAfter: 48 },
    ],
  },
  {
    seq: 10,
    title: 'Beacon activity returned on nw-web-prod-04 after remediation',
    description:
      'Reopened. The host was rebuilt from a known-good image nine days ago and cleared. Network detection now shows the same beaconing pattern to 198.51.100.24 starting last night.\n\nEither the rebuild image itself is compromised, or the original access vector is still open and was used again. The WAF mitigation for the upload endpoint is confirmed active, so a third path is possible.\n\nTreating this as a live incident rather than a recurrence of the closed one.',
    priority: 'P2',
    source: 'SIEM',
    status: 'REOPENED',
    category: 'Malicious Communication',
    subcategory: 'C2 Beacon',
    tags: ['c2', 'reinfection', 'golden-image', 'production'],
    assignee: 's.iyer',
    createdBy: 'admin',
    currentLevel: 'L2',
    group: GROUPS.investigation,
    createdDaysAgo: 0,
    assetHostnames: ['nw-web-prod-04'],
    comments: [
      { author: 's.iyer', hoursAfter: 0.5, body: 'Pulling the build pipeline logs for the image used in the rebuild. If the implant is baked into the image, every host built from it since is affected and that is a much larger blast radius.', internal: true },
    ],
    timeline: [
      { action: 'STATUS_CHANGED', description: 'Status changed from CLOSED to REOPENED', by: 'admin', hoursAfter: 0 },
    ],
  },
  {
    seq: 11,
    title: 'EDR quarantined a signed vendor installer, confirmed false positive',
    description:
      'EDR quarantined DeploymentAgent.msi on eleven finance workstations, classifying it as a generic dropper. The file is signed by our endpoint management vendor and the certificate chain validates.\n\nThe detection is a heuristic match on the installer unpacking to %TEMP% and creating a service, which the legitimate agent does.\n\nVendor confirmed the build hash. Added a hash-based exclusion and released the quarantined files. Reported the false positive upstream.',
    priority: 'P3',
    source: 'SIEM',
    status: 'CLOSED',
    category: 'Malware',
    subcategory: 'False Positive',
    tags: ['false-positive', 'edr', 'tuning', 'endpoint'],
    assignee: 'p.novak',
    createdBy: 'p.novak',
    currentLevel: 'L1',
    group: GROUPS.triage,
    createdDaysAgo: 12,
    assetHostnames: ['LT-FIN-1043'],
    comments: [
      { author: 'p.novak', hoursAfter: 2, body: 'Exclusion is by file hash, not by path or by publisher. A path exclusion on %TEMP% would have been faster and would also have blinded us to every real dropper that stages there.' },
    ],
  },
  {
    seq: 12,
    title: 'Onboard Cloudflare logs as a new SIEM source',
    description:
      'Submitted through the customer portal by Contoso Retail.\n\nWe would like Cloudflare HTTP request logs and firewall events forwarded into the shared SIEM so that web attack detections cover our storefront domains. Logpush to an S3 bucket is already configured on our side.\n\nRequested detections: SQL injection attempts, credential stuffing against /account/login, and bot traffic exceeding baseline.',
    priority: 'P3',
    source: 'CUSTOMER',
    status: 'TRIAGE',
    category: 'Service Request',
    subcategory: 'Log Source Onboarding',
    tags: ['onboarding', 'cloudflare', 'siem', 'customer-request'],
    assignee: 'j.okafor',
    createdBy: 'contoso.contact',
    currentLevel: 'L1',
    group: GROUPS.triage,
    createdDaysAgo: 6,
    customerName: 'Contoso Retail',
    assetHostnames: [],
    comments: [
      { author: 'j.okafor', hoursAfter: 20, body: 'Thanks for the details. We can read directly from your Logpush bucket, which avoids a second export path. We will need a cross-account role ARN with read access to the prefix. Sending the trust policy template today.' },
      { author: 'contoso.contact', hoursAfter: 44, body: 'Role created, ARN sent to your team over the secure channel. Bucket prefix is cf-logs/http_requests/ and cf-logs/firewall_events/.' },
      { author: 'j.okafor', hoursAfter: 48, body: 'Parser work is about two days. The three detections you listed map to rules we already run for other tenants, so those come with the source rather than needing separate development.', internal: true },
    ],
  },
  {
    seq: 13,
    title: 'Business email compromise attempt targeting accounts payable',
    description:
      'Three accounts payable staff received emails impersonating the CFO requesting an urgent wire transfer to a new supplier account. Display name matches exactly, envelope sender is a lookalike domain registered nine days ago.\n\nOne recipient replied before escalating. No transfer was initiated, the finance controls require dual approval for new payees regardless of who asks.\n\nLookalike domain reported for takedown. Inbound rule added to quarantine mail from the domain and its registrar sibling patterns.',
    priority: 'P2',
    source: 'CUSTOMER',
    status: 'RESOLVED',
    category: 'Phishing',
    subcategory: 'Business Email Compromise',
    tags: ['bec', 'phishing', 'finance', 'lookalike-domain'],
    assignee: 's.iyer',
    createdBy: 'm.reyes',
    currentLevel: 'L2',
    group: GROUPS.investigation,
    createdDaysAgo: 14,
    assetHostnames: [],
    comments: [
      { author: 's.iyer', hoursAfter: 3, body: 'The reply went out but contained no financial detail, the sender asked for the invoice reference. No harm from the reply itself, though it confirms the mailbox is live and we should expect follow-up attempts.' },
      { author: 'm.reyes', hoursAfter: 26, body: 'Dual approval on new payees is what stopped this, not a technical control. Worth stating plainly in the monthly report: the process held.', internal: true },
    ],
  },
  {
    seq: 14,
    title: 'Quarterly firewall rule review and cleanup',
    description:
      'Scheduled quarterly review of perimeter and internal segmentation rules on nw-fw-edge-01.\n\nScope:\n1. Identify rules with zero hits in 90 days and confirm with the owning team before removal.\n2. Review every any-any rule and record a business justification or remove it.\n3. Verify that rules added for temporary projects have expiry dates set.\n4. Produce the audit report for the compliance team.\n\nLast review removed 34 stale rules and found two temporary rules that had been in place for over a year.',
    priority: 'P4',
    source: 'MANUAL',
    status: 'NEW',
    category: 'Security Operations',
    subcategory: 'Configuration Review',
    tags: ['firewall', 'audit', 'compliance', 'quarterly'],
    assignee: 'p.novak',
    createdBy: 'm.reyes',
    currentLevel: 'L1',
    group: GROUPS.triage,
    createdDaysAgo: 11,
    assetHostnames: ['nw-fw-edge-01'],
  },
  {
    seq: 15,
    title: 'Third-party vendor VPN access recertification',
    description:
      'Quarterly recertification for external vendor accounts with VPN access. Twelve accounts across four vendors are in scope, three expire within 30 days.\n\nFor each account confirm:\n1. The engagement is still active.\n2. The named individual still works for the vendor.\n3. The access scope still matches what the work requires.\n4. MFA is enrolled and has been used in the last 90 days.\n\nAccounts that fail any check are disabled rather than deleted, so that access can be restored quickly if the check was wrong.',
    priority: 'P4',
    source: 'MANUAL',
    status: 'NEW',
    category: 'Access Management',
    subcategory: 'Access Review',
    tags: ['vendor', 'vpn', 'recertification', 'least-privilege'],
    assignee: 'j.okafor',
    createdBy: 'm.reyes',
    currentLevel: 'L1',
    group: GROUPS.triage,
    createdDaysAgo: 8,
    assetHostnames: ['nw-vpn-gw-01'],
  },
]

// ============================================================
// 告警
// ============================================================

export interface EnAlert {
  title: string
  description: string
  severity: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO'
  status: 'NEW' | 'ACKNOWLEDGED' | 'IN_PROGRESS' | 'RESOLVED' | 'CLOSED' | 'FALSE_POSITIVE'
  platform: 'SPLUNK' | 'ELK' | 'WAZUH' | 'OTHER'
  ruleName: string
  category: string
  mitreTactics: string[]
  mitreTechniques: string[]
  hostnames: string[]
  sourceIps: string[]
  destIps: string[]
  usernames: string[]
  tags: string[]
  /** 关联到哪张工单（按 TICKETS.seq）。null 表示还没归并 */
  ticketSeq: number | null
  occurrenceCount: number
  hoursAgo: number
  resolution?: string
}

export const ALERTS: EnAlert[] = [
  {
    title: 'Periodic outbound HTTPS with low jitter to known C2 infrastructure',
    description: 'nw-web-prod-03 contacted 198.51.100.24 every 60 seconds (+/- 12%) for 148 consecutive intervals. Destination appears in the curated C2 feed.',
    severity: 'CRITICAL', status: 'IN_PROGRESS', platform: 'SPLUNK',
    ruleName: 'Network - Beaconing Pattern To Threat Intel Destination',
    category: 'Command and Control',
    mitreTactics: ['TA0011'], mitreTechniques: ['T1071.001', 'T1573'],
    hostnames: ['nw-web-prod-03'], sourceIps: ['10.20.12.33'], destIps: ['198.51.100.24'], usernames: [],
    tags: ['c2', 'beacon', 'threat-intel'], ticketSeq: 1, occurrenceCount: 148, hoursAgo: 26,
  },
  {
    title: 'Periodic outbound HTTPS with low jitter to known C2 infrastructure',
    description: 'nw-web-prod-04 contacted 198.51.100.24 with the same interval signature observed on nw-web-prod-03.',
    severity: 'CRITICAL', status: 'IN_PROGRESS', platform: 'SPLUNK',
    ruleName: 'Network - Beaconing Pattern To Threat Intel Destination',
    category: 'Command and Control',
    mitreTactics: ['TA0011'], mitreTechniques: ['T1071.001'],
    hostnames: ['nw-web-prod-04'], sourceIps: ['10.20.12.34'], destIps: ['198.51.100.24'], usernames: [],
    tags: ['c2', 'beacon', 'threat-intel'], ticketSeq: 1, occurrenceCount: 132, hoursAgo: 25,
  },
  {
    title: 'RWX memory region with injected thread in web server process',
    description: 'EDR telemetry from nw-web-prod-03 shows an unbacked executable memory region inside the nginx worker process. No corresponding file on disk.',
    severity: 'CRITICAL', status: 'IN_PROGRESS', platform: 'WAZUH',
    ruleName: 'Endpoint - Unbacked Executable Memory In Service Process',
    category: 'Defense Evasion',
    mitreTactics: ['TA0005'], mitreTechniques: ['T1055.002'],
    hostnames: ['nw-web-prod-03'], sourceIps: ['10.20.12.33'], destIps: [], usernames: ['www-data'],
    tags: ['memory-resident', 'injection', 'edr'], ticketSeq: 1, occurrenceCount: 3, hoursAgo: 24,
  },
  {
    title: 'S3 bucket policy grants public read to all principals',
    description: 'PutBucketPolicy on northwind-kyc-uploads set Principal to "*" for s3:GetObject. Change originated from the Terraform automation role.',
    severity: 'CRITICAL', status: 'RESOLVED', platform: 'OTHER',
    ruleName: 'Cloud - S3 Bucket Made Publicly Readable',
    category: 'Cloud Posture',
    mitreTactics: ['TA0009'], mitreTechniques: ['T1530'],
    hostnames: [], sourceIps: [], destIps: [], usernames: ['svc_terraform_apply'],
    tags: ['aws', 's3', 'public-access', 'gdpr'], ticketSeq: 3, occurrenceCount: 1, hoursAgo: 74,
    resolution: 'Public access blocked at bucket and account level. Terraform module corrected to restore public_access_block.',
  },
  {
    title: 'Anonymous GET requests to newly public S3 bucket',
    description: '26 unauthenticated GET requests recorded against northwind-kyc-uploads during the exposure window from three distinct source addresses.',
    severity: 'HIGH', status: 'CLOSED', platform: 'OTHER',
    ruleName: 'Cloud - Anonymous Access To Sensitive Bucket',
    category: 'Cloud Posture',
    mitreTactics: ['TA0009'], mitreTechniques: ['T1530'],
    hostnames: [], sourceIps: ['192.0.2.66'], destIps: [], usernames: [],
    tags: ['aws', 's3', 'data-access'], ticketSeq: 3, occurrenceCount: 26, hoursAgo: 72,
    resolution: 'Access log analysis complete. Six requests retrieved distinct object keys, provided to privacy counsel.',
  },
  {
    title: 'High volume of failed VPN authentications from single ASN',
    description: '4,180 failed authentications against nw-vpn-gw-01 in 38 minutes from 42 addresses within one autonomous system. Username format matches public naming convention.',
    severity: 'HIGH', status: 'RESOLVED', platform: 'ELK',
    ruleName: 'Identity - Distributed Credential Stuffing Against VPN',
    category: 'Credential Access',
    mitreTactics: ['TA0006'], mitreTechniques: ['T1110.004'],
    hostnames: ['nw-vpn-gw-01'], sourceIps: ['203.0.113.19'], destIps: ['10.20.1.5'], usernames: ['j.okafor', 'p.novak', 's.iyer'],
    tags: ['vpn', 'credential-stuffing', 'brute-force'], ticketSeq: 5, occurrenceCount: 4180, hoursAgo: 214,
    resolution: 'Source ASN blocked at the edge. No successful authentication. MFA held.',
  },
  {
    title: 'Account lockout threshold reached',
    description: 'Two VPN accounts reached the lockout threshold during the credential stuffing window.',
    severity: 'MEDIUM', status: 'CLOSED', platform: 'ELK',
    ruleName: 'Identity - Multiple Account Lockouts In Short Window',
    category: 'Credential Access',
    mitreTactics: ['TA0006'], mitreTechniques: ['T1110'],
    hostnames: ['nw-vpn-gw-01'], sourceIps: ['203.0.113.19'], destIps: [], usernames: ['t.bergstrom', 'k.oyelaran'],
    tags: ['vpn', 'lockout'], ticketSeq: 5, occurrenceCount: 2, hoursAgo: 213,
    resolution: 'Password reset forced on both accounts as a precaution.',
  },
  {
    title: 'Cryptomining process with sustained high CPU',
    description: 'xmrig detected on LT-ENG-2291 with CPU above 90 percent for 47 minutes. Outbound connection to a mining pool proxy.',
    severity: 'HIGH', status: 'IN_PROGRESS', platform: 'WAZUH',
    ruleName: 'Endpoint - Known Cryptomining Binary Executed',
    category: 'Impact',
    mitreTactics: ['TA0040'], mitreTechniques: ['T1496'],
    hostnames: ['LT-ENG-2291'], sourceIps: ['10.20.60.91'], destIps: ['203.0.113.140'], usernames: ['k.oyelaran'],
    tags: ['cryptominer', 'endpoint', 'edr'], ticketSeq: 7, occurrenceCount: 12, hoursAgo: 118,
  },
  {
    title: 'Scheduled task created by unsigned binary',
    description: 'A scheduled task named SystemProfilerSync was created on LT-ENG-2291 by a binary with no valid Authenticode signature.',
    severity: 'MEDIUM', status: 'ACKNOWLEDGED', platform: 'WAZUH',
    ruleName: 'Endpoint - Persistence Via Scheduled Task From Unsigned Binary',
    category: 'Persistence',
    mitreTactics: ['TA0003'], mitreTechniques: ['T1053.005'],
    hostnames: ['LT-ENG-2291'], sourceIps: ['10.20.60.91'], destIps: [], usernames: ['k.oyelaran'],
    tags: ['persistence', 'scheduled-task'], ticketSeq: 7, occurrenceCount: 1, hoursAgo: 118,
  },
  {
    title: 'Large volume upload to personal cloud storage',
    description: 'DLP recorded 14.2 GB transferred from LT-ENG-2291 to a personal Dropbox account across four days. Sample content classified as source code and Confidential documents.',
    severity: 'HIGH', status: 'IN_PROGRESS', platform: 'OTHER',
    ruleName: 'DLP - Bulk Upload To Unsanctioned Cloud Storage',
    category: 'Exfiltration',
    mitreTactics: ['TA0010'], mitreTechniques: ['T1567.002'],
    hostnames: ['LT-ENG-2291'], sourceIps: ['10.20.60.91'], destIps: [], usernames: ['k.oyelaran'],
    tags: ['dlp', 'insider', 'exfiltration'], ticketSeq: 6, occurrenceCount: 61, hoursAgo: 96,
  },
  {
    title: 'OAuth consent granted to unverified publisher with mail scope',
    description: 'Application "Invoice Sync Pro" was granted Mail.Read and offline_access by a finance user. Publisher unverified, application registered eleven days ago.',
    severity: 'MEDIUM', status: 'NEW', platform: 'OTHER',
    ruleName: 'Identity - Consent Granted To Unverified OAuth Application',
    category: 'Initial Access',
    mitreTactics: ['TA0001'], mitreTechniques: ['T1566.002'],
    hostnames: [], sourceIps: [], destIps: [], usernames: ['t.bergstrom'],
    tags: ['m365', 'oauth', 'consent-phishing'], ticketSeq: 8, occurrenceCount: 1, hoursAgo: 5,
  },
  {
    title: 'Inbound mail from lookalike domain impersonating executive',
    description: 'Three messages with display name matching the CFO arrived from a domain registered nine days ago with one character substituted.',
    severity: 'HIGH', status: 'CLOSED', platform: 'OTHER',
    ruleName: 'Email - Executive Impersonation From Newly Registered Domain',
    category: 'Initial Access',
    mitreTactics: ['TA0001'], mitreTechniques: ['T1566.001'],
    hostnames: [], sourceIps: ['198.51.100.77'], destIps: [], usernames: ['t.bergstrom'],
    tags: ['bec', 'phishing', 'lookalike-domain'], ticketSeq: 13, occurrenceCount: 3, hoursAgo: 334,
    resolution: 'Domain reported for takedown. Quarantine rule added for the domain and sibling registrar patterns.',
  },
  {
    title: 'Volumetric flood against public web endpoint',
    description: 'Mixed UDP reflection and HTTP GET flood against /search peaking at 62 Gbps. CDN scrubbing engaged.',
    severity: 'CRITICAL', status: 'CLOSED', platform: 'SPLUNK',
    ruleName: 'Network - Volumetric Denial Of Service Against Public Endpoint',
    category: 'Impact',
    mitreTactics: ['TA0040'], mitreTechniques: ['T1498.002'],
    hostnames: ['nw-web-prod-03', 'nw-web-prod-04'], sourceIps: [], destIps: ['10.20.12.33'], usernames: [],
    tags: ['ddos', 'availability', 'cdn'], ticketSeq: 9, occurrenceCount: 1, hoursAgo: 430,
    resolution: 'CDN rate limit tightened on /search and JavaScript challenge enabled for that path.',
  },
  {
    title: 'Generic dropper heuristic on signed vendor installer',
    description: 'DeploymentAgent.msi flagged on eleven finance workstations. File is signed by the endpoint management vendor and the chain validates.',
    severity: 'MEDIUM', status: 'FALSE_POSITIVE', platform: 'WAZUH',
    ruleName: 'Endpoint - Generic Dropper Heuristic',
    category: 'Execution',
    mitreTactics: ['TA0002'], mitreTechniques: ['T1204.002'],
    hostnames: ['LT-FIN-1043'], sourceIps: ['10.20.62.43'], destIps: [], usernames: ['t.bergstrom'],
    tags: ['false-positive', 'edr', 'tuning'], ticketSeq: 11, occurrenceCount: 11, hoursAgo: 288,
    resolution: 'Hash-based exclusion added after vendor confirmed the build. Reported upstream as a false positive.',
  },
  {
    title: 'Kerberoasting - service ticket requests with RC4 encryption',
    description: 'nw-jump-01 requested 23 service tickets with RC4-HMAC in 90 seconds. Requesting account is not a known service enumeration tool operator.',
    severity: 'HIGH', status: 'ACKNOWLEDGED', platform: 'ELK',
    ruleName: 'Identity - Kerberoasting Service Ticket Request Burst',
    category: 'Credential Access',
    mitreTactics: ['TA0006'], mitreTechniques: ['T1558.003'],
    hostnames: ['nw-jump-01', 'NW-DC-01'], sourceIps: ['10.20.2.20'], destIps: ['10.20.4.10'], usernames: ['s.iyer'],
    tags: ['kerberoasting', 'active-directory'], ticketSeq: null, occurrenceCount: 1, hoursAgo: 9,
  },
  {
    title: 'NTDS.dit access attempt via volume shadow copy',
    description: 'A shadow copy was created on NW-DC-02 followed by a read of NTDS.dit. No scheduled backup job was running at that time.',
    severity: 'CRITICAL', status: 'NEW', platform: 'WAZUH',
    ruleName: 'Identity - Credential Dumping Via Shadow Copy',
    category: 'Credential Access',
    mitreTactics: ['TA0006'], mitreTechniques: ['T1003.003'],
    hostnames: ['NW-DC-02'], sourceIps: ['10.20.4.11'], destIps: [], usernames: ['svc_backup'],
    tags: ['credential-dumping', 'domain-controller', 'high-risk'], ticketSeq: null, occurrenceCount: 1, hoursAgo: 2,
  },
  {
    title: 'PowerShell download cradle with encoded command',
    description: 'Base64 encoded PowerShell command observed on LT-FIN-1043 invoking Net.WebClient against an external host.',
    severity: 'HIGH', status: 'NEW', platform: 'WAZUH',
    ruleName: 'Endpoint - Encoded PowerShell Download Cradle',
    category: 'Execution',
    mitreTactics: ['TA0002'], mitreTechniques: ['T1059.001', 'T1027'],
    hostnames: ['LT-FIN-1043'], sourceIps: ['10.20.62.43'], destIps: ['198.51.100.77'], usernames: ['t.bergstrom'],
    tags: ['powershell', 'obfuscation', 'download-cradle'], ticketSeq: null, occurrenceCount: 4, hoursAgo: 3,
  },
  {
    title: 'Impossible travel for a privileged account',
    description: 'Successful sign-in from two locations 6,100 km apart within 38 minutes for an account holding Global Administrator.',
    severity: 'HIGH', status: 'NEW', platform: 'OTHER',
    ruleName: 'Identity - Impossible Travel For Privileged Account',
    category: 'Initial Access',
    mitreTactics: ['TA0001'], mitreTechniques: ['T1078.004'],
    hostnames: [], sourceIps: ['203.0.113.19'], destIps: [], usernames: ['d.whitfield'],
    tags: ['m365', 'impossible-travel', 'privileged'], ticketSeq: null, occurrenceCount: 1, hoursAgo: 1,
  },
  {
    title: 'Firewall rule modified outside change window',
    description: 'An any-any allow rule was added to nw-fw-edge-01 at 03:12 local time. No approved change request covers that window.',
    severity: 'MEDIUM', status: 'ACKNOWLEDGED', platform: 'SPLUNK',
    ruleName: 'Infrastructure - Firewall Policy Change Outside Change Window',
    category: 'Defense Evasion',
    mitreTactics: ['TA0005'], mitreTechniques: ['T1562.004'],
    hostnames: ['nw-fw-edge-01'], sourceIps: ['10.20.1.1'], destIps: [], usernames: ['d.whitfield'],
    tags: ['firewall', 'change-control'], ticketSeq: null, occurrenceCount: 1, hoursAgo: 30,
  },
  {
    title: 'Excessive 401 responses against the customer portal API',
    description: '9,200 unauthenticated requests to /api/v2 endpoints in twelve minutes, mostly returning 401. Single source address.',
    severity: 'MEDIUM', status: 'RESOLVED', platform: 'SPLUNK',
    ruleName: 'Application - Authentication Failure Burst On API',
    category: 'Discovery',
    mitreTactics: ['TA0007'], mitreTechniques: ['T1595.002'],
    hostnames: ['nw-web-prod-03'], sourceIps: ['198.51.100.77'], destIps: ['10.20.12.33'], usernames: [],
    tags: ['api', 'enumeration', 'rate-limit'], ticketSeq: null, occurrenceCount: 9200, hoursAgo: 150,
    resolution: 'Source blocked at the WAF. Endpoint rate limit reduced.',
  },
  {
    title: 'New device enrolled in MFA immediately after password reset',
    description: 'A password reset was followed within four minutes by enrollment of a new authenticator device from an unfamiliar address.',
    severity: 'MEDIUM', status: 'NEW', platform: 'OTHER',
    ruleName: 'Identity - MFA Device Registered After Password Reset',
    category: 'Persistence',
    mitreTactics: ['TA0003'], mitreTechniques: ['T1556.006'],
    hostnames: [], sourceIps: ['203.0.113.19'], destIps: [], usernames: ['k.oyelaran'],
    tags: ['mfa', 'account-takeover'], ticketSeq: null, occurrenceCount: 1, hoursAgo: 7,
  },
  {
    title: 'Container escaped to host namespace',
    description: 'A workload in the staging cluster started a process in the host PID namespace. The pod spec does not request hostPID.',
    severity: 'HIGH', status: 'NEW', platform: 'OTHER',
    ruleName: 'Container - Process Started In Host Namespace',
    category: 'Privilege Escalation',
    mitreTactics: ['TA0004'], mitreTechniques: ['T1611'],
    hostnames: ['nw-db-prod-01'], sourceIps: ['10.20.20.15'], destIps: [], usernames: [],
    tags: ['kubernetes', 'container-escape', 'staging'], ticketSeq: null, occurrenceCount: 1, hoursAgo: 11,
  },
  {
    title: 'Database dump executed by an interactive session',
    description: 'pg_dump of the customers schema ran from an interactive psql session on nw-db-prod-01 outside the backup schedule.',
    severity: 'HIGH', status: 'ACKNOWLEDGED', platform: 'ELK',
    ruleName: 'Database - Bulk Export Outside Backup Window',
    category: 'Collection',
    mitreTactics: ['TA0009'], mitreTechniques: ['T1005'],
    hostnames: ['nw-db-prod-01'], sourceIps: ['10.20.20.15'], destIps: [], usernames: ['e.lindqvist'],
    tags: ['database', 'bulk-export'], ticketSeq: null, occurrenceCount: 1, hoursAgo: 20,
  },
  {
    title: 'Web shell signature in upload directory',
    description: 'A file matching a known web shell signature was written to the portal upload directory on nw-web-prod-04.',
    severity: 'CRITICAL', status: 'IN_PROGRESS', platform: 'WAZUH',
    ruleName: 'Endpoint - Web Shell Written To Web Root',
    category: 'Persistence',
    mitreTactics: ['TA0003'], mitreTechniques: ['T1505.003'],
    hostnames: ['nw-web-prod-04'], sourceIps: ['10.20.12.34'], destIps: [], usernames: ['www-data'],
    tags: ['web-shell', 'persistence', 'production'], ticketSeq: 10, occurrenceCount: 2, hoursAgo: 4,
  },
]

// ============================================================
// 资产
// ============================================================

export const ASSETS = [
  { name: 'NW-DC-01', type: 'SERVER', criticality: 'CRITICAL', hostname: 'NW-DC-01', ips: ['10.20.4.10'], os: 'Windows Server', osVersion: '2022', location: 'Frankfurt DC1', department: 'IT Infrastructure', owner: 'Dana Whitfield', description: 'Primary domain controller. Holds all five FSMO roles.' },
  { name: 'NW-DC-02', type: 'SERVER', criticality: 'CRITICAL', hostname: 'NW-DC-02', ips: ['10.20.4.11'], os: 'Windows Server', osVersion: '2022', location: 'Dublin DC2', department: 'IT Infrastructure', owner: 'Dana Whitfield', description: 'Secondary domain controller and DNS.' },
  { name: 'nw-web-prod-03', type: 'SERVER', criticality: 'HIGH', hostname: 'nw-web-prod-03', ips: ['10.20.12.33'], os: 'Ubuntu', osVersion: '22.04 LTS', location: 'Frankfurt DC1', department: 'Platform Engineering', owner: 'Rafael Castellanos', description: 'Customer portal frontend, behind the public load balancer.' },
  { name: 'nw-web-prod-04', type: 'SERVER', criticality: 'HIGH', hostname: 'nw-web-prod-04', ips: ['10.20.12.34'], os: 'Ubuntu', osVersion: '22.04 LTS', location: 'Dublin DC2', department: 'Platform Engineering', owner: 'Rafael Castellanos', description: 'Customer portal frontend, behind the public load balancer.' },
  { name: 'nw-db-prod-01', type: 'DATABASE', criticality: 'CRITICAL', hostname: 'nw-db-prod-01', ips: ['10.20.20.15'], os: 'Ubuntu', osVersion: '22.04 LTS', location: 'Frankfurt DC1', department: 'Platform Engineering', owner: 'Sanjay Iyer', description: 'PostgreSQL 16 primary. Holds customer and billing schemas.' },
  { name: 'nw-vpn-gw-01', type: 'NETWORK_DEVICE', criticality: 'HIGH', hostname: 'nw-vpn-gw-01', ips: ['10.20.1.5'], os: 'FortiOS', osVersion: '7.4.4', location: 'Frankfurt DC1', department: 'Network Operations', owner: 'Marisol Reyes', description: 'Remote access VPN concentrator. MFA enforced for all accounts.' },
  { name: 'nw-fw-edge-01', type: 'FIREWALL', criticality: 'CRITICAL', hostname: 'nw-fw-edge-01', ips: ['10.20.1.1'], os: 'PAN-OS', osVersion: '11.1.3', location: 'Frankfurt DC1', department: 'Network Operations', owner: 'Marisol Reyes', description: 'Perimeter firewall. Subject to quarterly rule review.' },
  { name: 'nw-jump-01', type: 'SERVER', criticality: 'HIGH', hostname: 'nw-jump-01', ips: ['10.20.2.20'], os: 'Windows Server', osVersion: '2022', location: 'Frankfurt DC1', department: 'IT Infrastructure', owner: 'Dana Whitfield', description: 'Administrative jump host. Session recording enabled.' },
  { name: 'LT-ENG-2291', type: 'WORKSTATION', criticality: 'MEDIUM', hostname: 'LT-ENG-2291', ips: ['10.20.60.91'], os: 'Windows', osVersion: '11 Pro 23H2', location: 'Berlin Office', department: 'Engineering', owner: 'Kemi Oyelaran', description: 'Engineering laptop. Currently isolated pending reimage.' },
  { name: 'LT-FIN-1043', type: 'WORKSTATION', criticality: 'MEDIUM', hostname: 'LT-FIN-1043', ips: ['10.20.62.43'], os: 'Windows', osVersion: '11 Pro 23H2', location: 'Berlin Office', department: 'Finance', owner: 'Tobias Bergstrom', description: 'Finance laptop with access to the payments console.' },
  { name: 'northwind-kyc-uploads', type: 'CLOUD_RESOURCE', criticality: 'CRITICAL', hostname: null, ips: [], os: null, osVersion: null, location: 'eu-central-1', department: 'Compliance', owner: 'Elin Lindqvist', description: 'S3 bucket holding identity documents from onboarding. Public access blocked at bucket and account level.' },
  { name: 'northwind-prod-eks', type: 'CONTAINER', criticality: 'HIGH', hostname: null, ips: [], os: null, osVersion: '1.29', location: 'eu-central-1', department: 'Platform Engineering', owner: 'Elin Lindqvist', description: 'Production EKS cluster running the API tier.' },
]

// ============================================================
// 服务目录（客户门户可提交的工单类型）
// ============================================================

export const CATALOG = [
  { name: 'Report a phishing email', category: 'Phishing', icon: 'mail-warning', order: 1, description: 'Forward a suspicious message for analysis. Attach the original as .eml if you can, a screenshot loses the headers we need.', priority: 'P3' },
  { name: 'Report a lost or stolen device', category: 'Endpoint', icon: 'smartphone', order: 2, description: 'Laptop, phone, or hardware token. Submit this even if you expect to find it, we can reverse a wipe but not an undetected theft.', priority: 'P2' },
  { name: 'Request a security exception', category: 'Governance', icon: 'file-warning', order: 3, description: 'Time-bound exception to a security standard. Requires a business justification, a compensating control, and an expiry date.', priority: 'P4' },
  { name: 'Onboard a new log source', category: 'Service Request', icon: 'plug', order: 4, description: 'Add an application or platform to SIEM monitoring. Tell us the log format, the expected volume, and which detections you need.', priority: 'P3' },
  { name: 'Request a vulnerability scan', category: 'Vulnerability Management', icon: 'scan-search', order: 5, description: 'Authenticated or unauthenticated scan of a host or application. Pre-release scans need at least three business days.', priority: 'P3' },
  { name: 'Report suspicious account activity', category: 'Identity', icon: 'user-x', order: 6, description: 'Unexpected MFA prompts, sign-in alerts from unfamiliar locations, or messages sent from your account that you did not send.', priority: 'P2' },
]

// ============================================================
// 知识库与剧本
// ============================================================

export const ARTICLES = [
  {
    title: 'Triage checklist: suspected C2 beaconing',
    category: 'Playbook Support',
    summary: 'What to confirm before declaring a beacon, and what to capture before anyone reboots the host.',
    tags: ['c2', 'triage', 'network'],
    content: `## When this applies

A detection reports periodic outbound connections with a consistent interval. Treat it as unconfirmed until the checks below pass.

## Confirm before escalating

1. **Interval consistency.** Plot connection times. Real beacons cluster tightly around a fixed interval with bounded jitter. Software update checks, telemetry agents, and monitoring probes also look periodic, so periodicity alone proves nothing.
2. **Destination reputation.** Check the destination against the threat intel feed and against passive DNS. A destination that resolves to a major CDN is far more likely to be a legitimate service.
3. **Process attribution.** Identify the process that owns the socket. A beacon inside a service process that has no business making outbound connections is a much stronger signal than one from a browser.
4. **Payload size regularity.** Beacon check-ins are small and uniform when idle. Uniform request sizes across hundreds of connections are hard to explain benignly.

## Capture before you change anything

Rebooting or isolating destroys the most useful evidence when the implant is memory resident.

1. Memory image first, then disk. Record hashes at capture time.
2. Netstat with process mapping, and the full process list with command lines.
3. Firewall and proxy logs for the full beacon window, not only the alerting period.

## Do not do these

- Do not block the destination before capturing memory. The operator may notice and burn the access.
- Do not run antivirus scans on the live host. They alter timestamps across the filesystem.
- Do not reimage until the initial access vector is identified. Rebuilding into the same exposure produces the same compromise, usually within days.`,
  },
  {
    title: 'Handling a public cloud storage exposure',
    category: 'Incident Response',
    summary: 'Containment order, evidence to preserve, and what the notification clock actually depends on.',
    tags: ['aws', 's3', 'gdpr', 'data-exposure'],
    content: `## Containment order

1. Revoke public access at the **account** level, not only the bucket. A bucket-level block can be undone by the same automation that created the exposure.
2. Preserve access logs before rotating anything. Some log destinations are themselves in the affected account.
3. Only then look for the root cause in the infrastructure code.

## Determining impact

The question is never "was it public", it is "was it read". Those are different findings with very different consequences.

- Pull server access logs and CloudFront logs for the entire exposure window, from policy change to policy revert.
- Separate scanning traffic from retrieval traffic. Scanners request the bucket root and stop. Retrieval of distinct object keys is what matters.
- Record the object keys retrieved. The regulator will ask what was in them, not how many requests occurred.

## The notification clock

Under GDPR Article 33 the 72-hour clock starts when the controller becomes aware of the breach, which is detection time, not exposure start. Document the detection timestamp precisely and keep it consistent across every artifact.

Do not let the ticket close before the notification decision is recorded in writing. Put the ticket in PENDING while counsel deliberates so the SLA clock does not run against a decision the team does not control.

## Preventing the recurrence

Fix the module, not the bucket. A manually corrected bucket reverts on the next apply.`,
  },
  {
    title: 'Phishing report triage: what to check in the first ten minutes',
    category: 'Playbook Support',
    summary: 'Header checks, safe detonation, and how to decide whether this is one report or a campaign.',
    tags: ['phishing', 'email', 'triage'],
    content: `## Ask for the original message

A screenshot or a forwarded copy loses the headers. Request the .eml or use the mail platform to retrieve the original from the mailbox.

## Header checks, in order

1. **Envelope sender versus display name.** Impersonation almost always shows a mismatch here.
2. **SPF, DKIM, DMARC results.** A DMARC pass on a lookalike domain is expected, the attacker controls that domain. The useful signal is a fail on a domain the attacker is impersonating.
3. **Received chain.** Look for the first hop outside your infrastructure and check its reputation.
4. **Domain age.** Newly registered domains are a strong signal when combined with executive impersonation.

## Detonation

Detonate links and attachments in the sandbox, never on a workstation. Record the final URL after redirects, credential harvesting pages often sit behind two or three hops through legitimate services.

## One report or a campaign

Search the mail platform for the same subject, the same sender domain, and the same URL across all mailboxes. Report volume tells you whether to run a targeted response or a bulk purge, and the count belongs in the ticket before you start remediating.

## Closing

If a user clicked, treat credential exposure as the default assumption. Reset the password and revoke active sessions rather than waiting for evidence of misuse.`,
  },
  {
    title: 'Insider risk cases: what security does and does not own',
    category: 'Process',
    summary: 'Evidence handling, legal hold, and why the technical response waits for HR.',
    tags: ['insider', 'dlp', 'hr', 'legal'],
    content: `## Security is a supporting function here

An insider case is an HR and Legal matter with a technical evidence component. Security collects and preserves, it does not decide the outcome and does not act unilaterally.

## Before anything else

1. Place a legal hold on the mailbox, the endpoint, and any shared drives the person uses.
2. Do not disable the account, wipe the device, or revoke access until HR confirms their process is ready. Acting early destroys evidence and tips off the subject.
3. Restrict ticket visibility. Insider tickets should not be readable by the whole SOC.

## Evidence quality

Everything you produce may be read by people outside security, possibly in a legal proceeding. Write for that audience.

- Timestamps with time zones, not relative descriptions.
- File names, sizes, and hashes rather than "large amounts of data".
- Distinguish what the logs show from what you infer. A DLP record proves an upload occurred, it does not prove intent.

## The summary document

Produce one page: what was observed, when, from which device, and by which account. Leave conclusions to the people whose job it is to draw them.`,
  },
  {
    title: 'Detection tuning: hash exclusions instead of path exclusions',
    category: 'Detection Engineering',
    summary: 'How to suppress a false positive without opening a hole the next attacker walks through.',
    tags: ['false-positive', 'edr', 'tuning'],
    content: `## The failure mode

A signed vendor installer trips a generic heuristic. The fastest fix is to exclude the path it unpacks to, usually %TEMP%. That fix also blinds the sensor to every real dropper that stages in the same place, which is most of them.

## Preferred order of exclusions

1. **File hash.** Precise, and it expires naturally when the vendor ships a new build. That forced review is a feature.
2. **Publisher plus product name.** Broader, acceptable for vendors that ship frequently. Verify the certificate chain first.
3. **Full path to a specific binary.** Only when the binary lives outside user-writable directories.
4. **Directory path.** Avoid. If it is unavoidable, scope it to a single machine and set a review date.

## Record why

Every exclusion needs the ticket number that justified it. An exclusion list without provenance becomes untouchable within a year, because nobody knows which entries are still needed.

## Report the false positive upstream

A tuned-out detection that is wrong for everyone stays wrong for everyone until someone tells the vendor.`,
  },
]

export const PLAYBOOKS = [
  {
    title: 'Confirmed C2 beacon on a production host',
    description: 'Evidence-first containment for a memory-resident implant on a host that cannot simply be powered off.',
    tags: ['c2', 'incident-response', 'production'],
    categories: ['Malicious Communication'],
    duration: 240,
    steps: [
      { order: 1, title: 'Confirm the detection', description: 'Verify interval consistency, destination reputation, and owning process. Record the confirming evidence in the ticket before proceeding.', expectedDuration: 20, isOptional: false },
      { order: 2, title: 'Capture volatile evidence', description: 'Memory image first, then process list with command lines and socket ownership. Hash every artifact at capture time.', expectedDuration: 40, isOptional: false },
      { order: 3, title: 'Assess service impact of isolation', description: 'Confirm the load balancer will fail over cleanly before isolating. Coordinate with the service owner if it will not.', expectedDuration: 15, isOptional: false },
      { order: 4, title: 'Isolate the host', description: 'Network-isolate through EDR rather than pulling the cable, so that the sensor keeps reporting.', expectedDuration: 5, isOptional: false },
      { order: 5, title: 'Identify the initial access vector', description: 'Review web, authentication, and deployment logs going back at least twice the beacon age. Do not rebuild until this is answered.', expectedDuration: 90, isOptional: false },
      { order: 6, title: 'Scope laterally', description: 'Hunt the same indicators across the fleet: destination, JA3 hash, implant configuration, and any credentials the host held.', expectedDuration: 60, isOptional: false },
      { order: 7, title: 'Rebuild and verify', description: 'Rebuild from a verified image. Confirm the access vector is closed before returning the host to service.', expectedDuration: 45, isOptional: false },
      { order: 8, title: 'Post-incident review', description: 'Record the detection gap. In this case EDR did not alert on an in-memory implant, which is a detection engineering item, not a failure of the responder.', expectedDuration: 30, isOptional: true },
    ],
  },
  {
    title: 'Public cloud storage exposure',
    description: 'Contain, measure actual retrieval, and preserve what the privacy assessment will need.',
    tags: ['aws', 's3', 'gdpr'],
    categories: ['Data Exposure'],
    duration: 180,
    steps: [
      { order: 1, title: 'Block public access at the account level', description: 'Account-level block first, then bucket level. A bucket-only fix can be reverted by the automation that caused the exposure.', expectedDuration: 10, isOptional: false },
      { order: 2, title: 'Preserve access logs', description: 'Copy server access logs and CDN logs for the full exposure window to a separate account before anything rotates them.', expectedDuration: 20, isOptional: false },
      { order: 3, title: 'Establish the exposure window', description: 'From the policy change event in the audit trail to the revert. Record both timestamps with time zone.', expectedDuration: 15, isOptional: false },
      { order: 4, title: 'Separate scanning from retrieval', description: 'Classify each anonymous request. Retrieval of distinct object keys is the finding, scanning of the bucket root is not.', expectedDuration: 45, isOptional: false },
      { order: 5, title: 'Hand the assessment to privacy counsel', description: 'Provide the object keys retrieved and the detection timestamp. Move the ticket to PENDING so the SLA clock pauses.', expectedDuration: 20, isOptional: false },
      { order: 6, title: 'Fix the infrastructure code', description: 'Correct the module and add a policy check to the pipeline. A manually corrected bucket reverts on the next apply.', expectedDuration: 60, isOptional: false },
    ],
  },
  {
    title: 'Phishing campaign response',
    description: 'From a single user report to a scoped bulk remediation.',
    tags: ['phishing', 'email'],
    categories: ['Phishing'],
    duration: 120,
    steps: [
      { order: 1, title: 'Obtain the original message', description: 'Retrieve the .eml from the mail platform. A forwarded copy or screenshot loses the headers.', expectedDuration: 10, isOptional: false },
      { order: 2, title: 'Analyse headers and detonate', description: 'Check envelope sender, authentication results, received chain, and domain age. Detonate links and attachments in the sandbox.', expectedDuration: 30, isOptional: false },
      { order: 3, title: 'Scope the campaign', description: 'Search all mailboxes for the sender domain, subject, and final URL. Record the recipient count in the ticket before remediating.', expectedDuration: 20, isOptional: false },
      { order: 4, title: 'Identify who interacted', description: 'Determine who opened, clicked, or replied. Treat any click as credential exposure by default.', expectedDuration: 20, isOptional: false },
      { order: 5, title: 'Remediate', description: 'Purge from mailboxes, block the sender domain and URL, reset credentials and revoke sessions for anyone who clicked.', expectedDuration: 30, isOptional: false },
      { order: 6, title: 'Report the domain', description: 'Submit the lookalike domain for takedown and add sibling registrar patterns to the quarantine rule.', expectedDuration: 10, isOptional: true },
    ],
  },
  {
    title: 'Suspected insider data exfiltration',
    description: 'Evidence preservation and coordination with HR and Legal. Security supports, it does not lead.',
    tags: ['insider', 'dlp', 'legal'],
    categories: ['Insider Risk'],
    duration: 300,
    steps: [
      { order: 1, title: 'Restrict ticket visibility', description: 'Limit the ticket to the assigned analyst and the SOC manager before adding any detail.', expectedDuration: 5, isOptional: false },
      { order: 2, title: 'Place a legal hold', description: 'Mailbox, endpoint, and shared drives. Do this before any account or device action.', expectedDuration: 20, isOptional: false },
      { order: 3, title: 'Notify HR and Legal', description: 'They own the case. Agree on who acts, when, and what security is authorised to do.', expectedDuration: 30, isOptional: false },
      { order: 4, title: 'Collect evidence without alerting the subject', description: 'No remote wipe, no account disable, no device collection until HR is ready. Early action destroys evidence.', expectedDuration: 120, isOptional: false },
      { order: 5, title: 'Produce the evidence summary', description: 'One page: what, when, which device, which account. File names, sizes, hashes, and time zones. Observations separate from inferences.', expectedDuration: 60, isOptional: false },
      { order: 6, title: 'Support the HR meeting', description: 'Attend as a technical witness only. Answer what the logs show, do not characterise intent.', expectedDuration: 60, isOptional: true },
    ],
  },
]

// ============================================================
// 派工与自动化规则
// ============================================================

export const ASSIGNMENT_RULES = [
  {
    name: 'P1 incidents to investigation', priority: 100, strategy: 'SKILL_MATCH', targetGroup: GROUPS.investigation,
    description: 'P1 tickets skip first-line triage and go straight to L2 with skill matching.',
    conditions: [{ field: 'priority', operator: 'eq', value: 'P1' }],
    fallbackGroups: [GROUPS.threatHunting], skills: ['forensics', 'network'],
  },
  {
    name: 'Cloud incidents to cloud security', priority: 90, strategy: 'SKILL_MATCH', targetGroup: GROUPS.cloudSec,
    description: 'Anything categorised as cloud posture or data exposure goes to the cloud security group.',
    conditions: [{ field: 'category', operator: 'in', value: ['Data Exposure', 'Cloud Posture'] }],
    fallbackGroups: [GROUPS.investigation], skills: ['aws', 'iam'],
  },
  {
    name: 'Phishing reports to triage, least loaded', priority: 80, strategy: 'LEAST_LOADED', targetGroup: GROUPS.triage,
    description: 'Phishing volume is high and mostly routine, so balance it across first-line rather than matching skills.',
    conditions: [{ field: 'category', operator: 'eq', value: 'Phishing' }],
    fallbackGroups: [], skills: [],
  },
  {
    name: 'Customer submissions to the owning analyst', priority: 70, strategy: 'CUSTOMER_OWNER', targetGroup: GROUPS.triage,
    description: 'Tickets from the customer portal go to the analyst who owns that customer relationship.',
    conditions: [{ field: 'source', operator: 'eq', value: 'CUSTOMER' }],
    fallbackGroups: [GROUPS.triage], skills: [],
  },
  {
    name: 'Default round robin', priority: 10, strategy: 'ROUND_ROBIN', targetGroup: GROUPS.triage,
    description: 'Catch-all for anything the rules above do not match.',
    conditions: [], fallbackGroups: [], skills: [], isDefault: true,
  },
]

// 条件与动作必须是引擎认的格式（server/ee/services/automation.ts 的 conditionGroupSchema / actionsSchema，
// 有测试把关）：写成别的格式时条件组等于空，会对每张工单都命中。除发通知外，动作只能作用于工单。
export const AUTOMATION_RULES = [
  {
    name: 'Tag and prioritise CISA KEV vulnerabilities', trigger: 'TICKET_CREATED', status: 'ACTIVE', priority: 90,
    description: 'Vulnerability tickets referencing a CVE in the KEV catalog are raised to P2 and tagged for the weekly exposure report.',
    conditions: { all: [{ field: 'category', operator: 'eq', value: 'Vulnerability Management' }, { field: 'tags', operator: 'contains', value: 'cisa-kev' }] },
    actions: [{ type: 'set_priority', priority: 'P2' }, { type: 'add_tag', tags: ['exposure-report'] }],
    executionCount: 34, successCount: 34, failureCount: 0,
  },
  {
    name: 'Alert threat hunting when a P1 breaches its SLA', trigger: 'SLA_BREACHED', status: 'ACTIVE', priority: 100,
    description: 'A P1 that breaches an SLA target is tagged, and the threat hunting group and SOC managers are notified.',
    conditions: { all: [{ field: 'priority', operator: 'eq', value: 'P1' }] },
    actions: [
      { type: 'add_tag', tags: ['sla-escalated'] },
      { type: 'send_notification', channel: 'IN_APP', target: GROUPS.threatHunting, content: '{{ticketNumber}} breached its SLA: {{title}}' },
      { type: 'send_notification', channel: 'IN_APP', target: 'managers', content: '{{ticketNumber}} breached its SLA: {{title}}' },
    ],
    executionCount: 6, successCount: 6, failureCount: 0,
  },
  {
    name: 'Tag open P1 tickets for the daily review', trigger: 'SCHEDULED', status: 'ACTIVE', priority: 20,
    description: 'Every day at 08:00, P1 tickets still in triage or in progress are tagged for the shift lead to review.',
    triggerConfig: { cronExpression: '0 8 * * *', timezone: 'Europe/Berlin' },
    conditions: { all: [{ field: 'priority', operator: 'eq', value: 'P1' }, { field: 'status', operator: 'in', value: ['TRIAGE', 'IN_PROGRESS'] }] },
    actions: [{ type: 'add_tag', tags: ['daily-review'] }],
    executionCount: 212, successCount: 209, failureCount: 3,
  },
  {
    name: 'Notify investigators of C2 and impact alerts', trigger: 'ALERT_RECEIVED', status: 'ACTIVE', priority: 85,
    description: 'High and critical command and control or impact alerts notify the investigation group as soon as they arrive.',
    conditions: { all: [{ field: 'category', operator: 'in', value: ['Command and Control', 'Impact'] }, { field: 'severity', operator: 'in', value: ['HIGH', 'CRITICAL'] }] },
    actions: [{ type: 'send_notification', channel: 'IN_APP', target: GROUPS.investigation, content: '{{severity}} alert: {{title}}' }],
    executionCount: 3, successCount: 3, failureCount: 0,
  },
  {
    name: 'Draft: remind the assignee before an SLA breach', trigger: 'SLA_WARNING', status: 'DRAFT', priority: 30,
    description: 'Not enabled yet. Adds an internal note to P1 and P2 tickets that are about to breach; the wording needs a review before it goes live.',
    conditions: { all: [{ field: 'priority', operator: 'in', value: ['P1', 'P2'] }] },
    actions: [{ type: 'add_comment', content: 'This ticket is about to breach its SLA. Please update it or escalate.' }],
    executionCount: 0, successCount: 0, failureCount: 0,
  },
]

// ============================================================
// 审计日志
// ============================================================

export const AUDIT_EVENTS = [
  { type: 'LOGIN', action: 'User signed in', severity: 'INFO', user: 'm.reyes', resourceType: 'Session', minutesAgo: 12, ip: '10.20.60.14' },
  { type: 'TICKET_CREATE', action: 'Ticket created', severity: 'INFO', user: 'admin', resourceType: 'Ticket', resourceName: 'Beacon activity returned on nw-web-prod-04', minutesAgo: 25, ip: '10.20.4.10' },
  { type: 'TICKET_STATUS', action: 'Ticket reopened', severity: 'WARNING', user: 'admin', resourceType: 'Ticket', resourceName: 'TKT reopened after remediation', minutesAgo: 24, ip: '10.20.4.10' },
  { type: 'ALERT_BULK_STATUS', action: 'Alert acknowledged', severity: 'INFO', user: 'j.okafor', resourceType: 'Alert', resourceName: 'Kerberoasting service ticket request burst', minutesAgo: 95, ip: '10.20.60.21' },
  { type: 'CONFIG_UPDATE', action: 'WAF rule deployed', severity: 'WARNING', user: 'r.castellanos', resourceType: 'Integration', resourceName: 'Edge WAF ruleset', minutesAgo: 140, ip: '10.20.60.33' },
  { type: 'SECURITY', action: 'Second factor enrolled', severity: 'INFO', user: 'p.novak', resourceType: 'User', minutesAgo: 220, ip: '10.20.60.28' },
  { type: 'TICKET_UPDATE', action: 'Ticket assigned', severity: 'INFO', user: 'm.reyes', resourceType: 'Ticket', resourceName: 'Cobalt Strike beacon traffic', minutesAgo: 300, ip: '10.20.60.14' },
  { type: 'USER_UPDATE', action: 'Role changed from L1_ANALYST to L2_ANALYST', severity: 'WARNING', user: 'admin', resourceType: 'User', resourceName: 'Petra Novak', minutesAgo: 420, ip: '10.20.4.10' },
  { type: 'TICKET_DELETE', action: 'Ticket deleted', severity: 'WARNING', user: 'm.reyes', resourceType: 'Ticket', resourceName: 'Duplicate of phishing report', minutesAgo: 620, ip: '10.20.60.14' },
  { type: 'REPORT_GENERATE', action: 'Ticket list exported to CSV', severity: 'WARNING', user: 'm.reyes', resourceType: 'Report', resourceName: '312 rows', minutesAgo: 700, ip: '10.20.60.14' },
  { type: 'LOGIN_FAILED', action: 'Sign-in failed, incorrect password', severity: 'WARNING', user: null, resourceType: 'Session', resourceName: 'okafor@northwind.demo', minutesAgo: 780, ip: '203.0.113.19', success: false, error: 'Invalid credentials' },
  { type: 'CONFIG_CREATE', action: 'Webhook endpoint created', severity: 'INFO', user: 'admin', resourceType: 'WebhookConfig', resourceName: 'CrowdStrike Falcon', minutesAgo: 1100, ip: '10.20.4.10' },
  { type: 'TICKET_UPDATE', action: 'Automation rule matched and applied', severity: 'INFO', user: null, resourceType: 'AutomationRule', resourceName: 'Tag and prioritise CISA KEV vulnerabilities', minutesAgo: 1400, ip: null },
  { type: 'TICKET_UPDATE', action: 'SLA first response target breached', severity: 'CRITICAL', user: null, resourceType: 'Ticket', resourceName: 'Public S3 bucket exposing customer identity documents', minutesAgo: 1600, ip: null },
  { type: 'LOGIN', action: 'User signed out', severity: 'INFO', user: 's.iyer', resourceType: 'Session', minutesAgo: 1800, ip: '10.20.60.19' },
  { type: 'KB_UPDATE', action: 'Article published', severity: 'INFO', user: 'r.castellanos', resourceType: 'KnowledgeArticle', resourceName: 'Triage checklist: suspected C2 beaconing', minutesAgo: 2400, ip: '10.20.60.33' },
  { type: 'USER_CREATE', action: 'User account created', severity: 'WARNING', user: 'admin', resourceType: 'User', resourceName: 'Alice Brennan (Contoso Retail)', minutesAgo: 3000, ip: '10.20.4.10' },
  { type: 'CONFIG_UPDATE', action: 'SLA rule updated', severity: 'WARNING', user: 'm.reyes', resourceType: 'SlaRule', resourceName: 'P2 High SLA', minutesAgo: 3600, ip: '10.20.60.14' },
  { type: 'CONFIG_CREATE', action: 'API key issued', severity: 'WARNING', user: 'admin', resourceType: 'ApiKey', resourceName: 'cloud-posture-scanner', minutesAgo: 4300, ip: '10.20.4.10' },
]

// ============================================================
// 站内通知
// ============================================================

export const NOTIFICATIONS = [
  { type: 'SLA_BREACHED', priority: 'URGENT', title: 'SLA breached', message: 'First response target missed on the S3 exposure ticket. Escalated to the threat hunting group.', ticketSeq: 3, minutesAgo: 40, read: false },
  { type: 'TICKET_ASSIGNED', priority: 'HIGH', title: 'P1 ticket assigned to you', message: 'Cobalt Strike beacon traffic from two production web servers requires immediate attention.', ticketSeq: 1, minutesAgo: 90, read: false },
  { type: 'MENTION', priority: 'NORMAL', title: 'You were mentioned', message: 'Sanjay Iyer mentioned you on the beacon investigation asking for EDR memory analysis support.', ticketSeq: 1, minutesAgo: 150, read: false },
  { type: 'TICKET_ESCALATED', priority: 'HIGH', title: 'Ticket escalated to L3', message: 'The beacon investigation moved from L2 to L3 for malware analysis support.', ticketSeq: 1, minutesAgo: 240, read: false },
  { type: 'SLA_WARNING', priority: 'HIGH', title: 'SLA warning', message: 'Resolution target on the NetScaler CVE ticket is 90 minutes away.', ticketSeq: 4, minutesAgo: 320, read: true },
  { type: 'TICKET_COMMENTED', priority: 'NORMAL', title: 'New comment', message: 'Contoso Retail replied on the Cloudflare log source onboarding request.', ticketSeq: 12, minutesAgo: 900, read: true },
  { type: 'SYSTEM_ALERT', priority: 'HIGH', title: 'SIEM connection failed', message: 'Splunk primary connection timed out. Alert ingestion from that platform has stopped.', ticketSeq: null, minutesAgo: 480, read: true },
  { type: 'TICKET_RESOLVED', priority: 'NORMAL', title: 'Ticket resolved', message: 'The VPN credential stuffing ticket was resolved by Petra Novak.', ticketSeq: 5, minutesAgo: 1300, read: true },
  { type: 'REMINDER', priority: 'LOW', title: 'Recertification due', message: 'Vendor VPN access recertification has three accounts expiring within 30 days.', ticketSeq: 15, minutesAgo: 2000, read: true },
]

// ============================================================
// SLA 违约记录
// ============================================================

export const SLA_BREACHES = [
  { ticketSeq: 3, node: 'firstResponse', delayMinutes: 47, hoursAgo: 68, escalated: true, escalationTarget: GROUPS.threatHunting },
  { ticketSeq: 6, node: 'firstHandle', delayMinutes: 132, hoursAgo: 84, escalated: false },
  { ticketSeq: 12, node: 'firstResponse', delayMinutes: 26, hoursAgo: 128, escalated: false },
]
