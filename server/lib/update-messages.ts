// SPDX-License-Identifier: AGPL-3.0-only
// SPDX-FileCopyrightText: 2026 Anhui Reallysec Information Technology Ltd.
/**
 * 在线更新文案：中文原文 → 英文，经 lib/messages.ts 的 toEnglish 生效。
 *
 * 原文由宿主上的 rst-update.sh、updater 侧车、install.sh 写进状态文件，或由更新包校验抛出。
 * why 在 app 里翻，而不是让脚本写英文：updater 镜像只在重跑 install.sh 时才换新，一键更新后
 * 跑的仍是旧脚本；更新记录里也已经存了旧的中文原因。脚本又不知道看页面的人用哪种语言。
 *
 * {0} {1} … 是脚本插进来的值（版本号、路径），原样搬到英文里。
 * tests/server/update-messages.test.ts 会扫这几处源码：改了文案没改这里就红。
 */
const TEMPLATES: ReadonlyArray<readonly [zh: string, en: string]> = [
  // ===== rst-update.sh：进度与结局 =====
  ['复核暂存的 release {0}', 'Verifying the staged release {0}'],
  ['安装 {0} 被中断,但新版本已确认健康,补记为安装成功', 'The {0} install was interrupted, but the new version is healthy, so it was recorded as installed'],
  ["安装 {0} 在切换版本之前被中断,站点仍是 '{1}',没有改动;可以重新安装", 'The {0} install was interrupted before switching versions. The site is unchanged and still runs {1}. You can install again'],
  ["安装 {0} 被中断且新版本不健康,已回滚到 '{1}' 并确认健康", 'The {0} install was interrupted and the new version was unhealthy. Rolled back to {1}, which is healthy'],
  ["安装 {0} 被中断且新版本不健康;已切回 '{1}',但它也没通过健康检查,需人工介入:{2}", 'The {0} install was interrupted and the new version was unhealthy. Switched back to {1}, but it also failed its health check. Manual action is needed: {2}'],
  ['安装 {0}', 'Installing {0}'],
  ['release {0} 已上线', 'Release {0} is live'],
  ["当前运行 '{0}' 健康,以当前版本为准,已丢弃未收尾的 {1} 安装记录(此后不提供回退到更早版本)", 'The running version {0} is healthy and was kept. The unfinished {1} install record was discarded, so rolling back to an earlier version is no longer available'],
  ['已在宿主手动回滚到 {0}', 'Rolled back to {0} manually on the host'],

  // ===== rst-update.sh：安装失败 =====
  ['{0} 是符号链接,拒绝使用', '{0} is a symbolic link, so it was refused'],
  ['无法创建 {0}', 'Could not create {0}'],
  ['旧版 rst-update 的锁 {0} 存在(1.2.4 及以前的脚本正在运行?);确认没有安装在跑后删除它再重试', 'A lock from an older rst-update exists at {0} (is a script from 1.2.4 or earlier running?). Make sure no install is running, delete it, then retry'],
  ['另一个 rst-update 正在运行(锁 {0} 被持有);中止', 'Another rst-update is running (it holds the lock {0}). Aborted'],
  ['另一个 rst-update 正在运行(锁 {0},持有者 {1});中止', 'Another rst-update is running (lock {0}, held by {1}). Aborted'],
  ['每日备份(pg_dump)运行超过 {0}s 仍未结束;未做任何改动,等备份完成后重跑', 'The daily backup (pg_dump) was still running after {0} s. Nothing was changed. Run the update again when the backup is done'],
  ['停止 {0} 失败;未做任何改动', 'Could not stop {0}. Nothing was changed'],
  ['无法在 {0} 建临时文件', 'Could not create a temporary file in {0}'],
  ['无暂存 release({0} 缺失);应用需先下载一个', 'No release is staged ({0} is missing). Download one in the app first'],
  ['上一次安装没有收尾({0} 存在,可能被中断);先执行 rst-update.sh --recover,不要直接 --rollback', 'The last install did not finish ({0} exists; it may have been interrupted). Run rst-update.sh --recover first, not --rollback'],
  ['上一次安装没有收尾({0} 存在,可能被中断);先执行 rst-update.sh --recover', 'The last install did not finish ({0} exists; it may have been interrupted). Run rst-update.sh --recover first'],
  ['暂存指针无 staged_version', 'The staging record has no staged_version'],
  ['暂存指针里的版本号不合法', 'The version in the staging record is invalid'],
  ['staged release {0} 需要 updater >= {1}(本机 {2})。从客户控制台下载更新的 rst-update.sh 后重跑。', 'Staged release {0} needs updater version {1} or later (this host has {2}). Download a newer rst-update.sh from the customer console and run it again.'],
  ["暂存 manifest 无 'image' 构件", 'The staged manifest has no image artifact'],
  ['暂存镜像构件不在磁盘: {0}', 'The staged image is not on disk: {0}'],
  ['docker load 失败;当前安装原封不动', 'docker load failed. The current install is unchanged'],
  ['连不上数据库({0}),无法记录迁移状态;未做任何改动', 'Could not reach the database ({0}) to record the migration state. Nothing was changed'],
  ["compose up 失败;执行 rst-update.sh --recover 收尾(没有新迁移会回到 '{0}')", 'compose up failed. Run rst-update.sh --recover to finish (it returns to {0} if there are no new migrations)'],
  ['release {0} 未过健康检查(见 {1});未回滚', 'Release {0} failed its health check (see {1}) and was not rolled back'],
  ["release {0} 未过健康检查,已回滚到 '{1}' 并确认健康(见 {2})", 'Release {0} failed its health check. Rolled back to {1}, which is healthy (see {2})'],
  ["release {0} 未过健康检查;已切回 '{1}',但它也没通过健康检查,需人工介入:{2}", 'Release {0} failed its health check. Switched back to {1}, but it also failed its health check. Manual action is needed: {2}'],

  // ===== rst-update.sh：收尾被中断的安装 =====
  ['没有未收尾的安装记录:上次安装在切换版本之前就停了,站点没有改动,可以重新安装', 'There is no unfinished install. The last one stopped before switching versions and the site is unchanged. You can install again'],
  ['{0} 内容不合法', '{0} has invalid content'],
  [
    ".env 的 {0} 是 '{1}',既不是切换前的 '{2}' 也不是目标 {3},而且 '{4}' 没通过健康检查。先让站点恢复健康(docker compose logs app 排查,或重跑 install.sh);确认当前版本正常、没有安装在运行后再执行 --recover,或直接删除 .rst-update/attempt.env 与 .rst-update/migrations-pending.txt",
    '{0} in .env is {1}, which is neither the previous version {2} nor the target {3}, and {4} failed its health check. Get the site healthy first (check docker compose logs app, or re-run install.sh). When the current version works and no install is running, run --recover, or delete .rst-update/attempt.env and .rst-update/migrations-pending.txt',
  ],
  ['{0} 不健康,且无法确认数据库迁移状态(停不住 {1}、数据库没在运行,或迁移基线文件缺失),不自动回滚;按上面的指引处理', '{0} is unhealthy and the database migration state is unknown ({1} could not be stopped, the database is not running, or the migration baseline is missing), so it was not rolled back. Follow the steps in docker compose logs updater'],
  ['{0} 不健康且已应用数据库迁移 {1},不能回滚;按上面的指引处理', '{0} is unhealthy and has already applied database migrations ({1}), so it cannot be rolled back. Follow the steps in docker compose logs updater'],

  // ===== rst-update.sh：一键安装前的复核 =====
  ['暂存文件缺失、不是普通文件或大小不符: {0}', 'A staged file is missing, is not a regular file, or has the wrong size: {0}'],
  ['查不到 {0} 所在盘的剩余空间,未做任何改动', 'Could not read the free space on the disk that holds {0}. Nothing was changed'],
  ['磁盘余量不足:镜像拷贝与 docker load 约需 {0} MB,另需保留 {1} MB,{2} 所在盘只剩 {3} MB;未做任何改动', 'Not enough disk space: copying and loading the image needs about {0} MB plus {1} MB in reserve, but the disk that holds {2} has only {3} MB left. Nothing was changed'],
  ["版本号不合法: '{0}'", "Invalid version: '{0}'"],
  ['本机 dd 不支持 iflag={0}(BusyBox?);一键复核需要 GNU coreutils 的 dd,请改用无参数的 rst-update.sh 手动安装', 'dd on this host does not support iflag={0} (BusyBox?). One-click install needs dd from GNU coreutils. Install manually by running rst-update.sh without arguments'],
  ['暂存目录 {0} 不存在,或路径上有符号链接;拒绝', 'The staging directory {0} does not exist or its path contains a symbolic link, so it was refused'],
  ["暂存的版本是 '{0}',不是请求安装的 {1};请刷新页面后重试", 'The staged version is {0}, not the requested {1}. Refresh the page and try again'],
  ['暂存指针里没有 image 构件', 'The staging record has no image artifact'],
  ['暂存镜像缺失或大小未知', 'The staged image is missing or its size is unknown'],
  ['.env 里没有 {0},无法确定当前运行的可信镜像', '{0} is not set in .env, so the trusted running image cannot be determined'],
  [
    '复核未通过:{0}。暂存的更新可能被篡改或损坏:不要用 rst-update.sh 手动安装它。在宿主删除 data/release/current.json 与 data/release/staging 后,到后台重新下载',
    'Verification failed: {0}. The staged update may be corrupted or tampered with. Do not install it manually with rst-update.sh. Delete data/release/current.json and data/release/staging on the host, then download it again here',
  ],
  ['当前镜像 {0} 不含 verify-release(1.2.5 之前的版本),无法一键复核;这一次请在宿主手动执行 rst-update.sh 安装', 'The current image {0} has no verify-release (it is older than 1.2.5), so one-click install cannot verify the update. Run rst-update.sh on the host this time'],
  ['复核没能运行({0});不要手动安装,先看 docker compose logs updater', 'Verification could not run ({0}). Do not install manually. Check docker compose logs updater first'],
  ['复核结果与待加载镜像不一致', 'the verified image is not the one about to be loaded'],

  // ===== rst-update.sh：宿主上手动回滚 =====
  ['无可回滚({0} 缺失)', 'Nothing to roll back to ({0} is missing)'],
  ["installed.json 里的 previous 不是合法版本号: '{0}'", "previous in installed.json is not a valid version: '{0}'"],
  ['installed.json 没有记录上一个版本(首装或已回滚过一次),无可回滚', 'installed.json has no previous version (first install, or already rolled back once), so there is nothing to roll back to'],
  ['查不到数据库迁移状态,不回滚(数据库是否在运行?)', 'Could not read the database migration state, so nothing was rolled back (is the database running?)'],
  ["不能只换回旧镜像;须先还原升级前的数据库备份(./backups),再把 .env 的 {0} 改回 '{1}'", 'Switching back to the old image is not enough. Restore the database backup from before the update (./backups) first, then set {0} in .env back to {1}'],
  ["回滚到 '{0}' 未过健康检查;需人工介入", 'Rolled back to {0}, but it failed its health check. Manual action is needed'],

  // ===== docker/updater/server.mjs =====
  ['无法启动安装: {0}', 'Could not start the install: {0}'],
  ['安装进程异常退出(信号 {0}),停在「{1}」阶段', 'The install process was killed (signal {0}) while {1}'],
  ['安装进程异常退出(退出码 {0}),停在「{1}」阶段', 'The install process exited unexpectedly (exit code {0}) while {1}'],
  ['updater 重启时宿主上另有 rst-update.sh 在运行(锁持有者 {0} pid {1}),本次一键安装已中断;等它结束后刷新页面查看结果', 'When the updater restarted, another rst-update.sh was running on the host (lock held by {0}, pid {1}), so this install was interrupted. Refresh the page when it finishes'],
  ['updater 重启,正在检查被中断的安装并收尾 ...', 'The updater restarted and is checking the interrupted install ...'],
  ['updater 重启,安装 {0} 在「{1}」阶段被中断;这时还没改动站点,可以重新安装', 'The updater restarted and interrupted the {0} install while {1}. The site was not changed. You can install again'],

  // ===== install.sh：这条本来就是中英两段 =====
  ['安装包升级没有完成，不会自动回滚，请排除原因后重跑 install.sh。 / {0}', '{0}'],

  // ===== 更新包校验（lib/rstlic）：下载时直接报给页面，一键安装时嵌在「复核未通过」里 =====
  ['无法打开 {0}: {1}', 'could not open {0}: {1}'],
  ['{0} 不是普通文件', '{0} is not a regular file'],
  ['交付包无法读取: {0}', 'could not read the package: {0}'],
  ['签名 manifest 的版本 {0} 与请求安装的 {1} 不符', 'the signed manifest is for version {0}, not the requested {1}'],
  ['拒绝安装 {0}:不比运行中的 {1} 新(防降级)', 'refused to install {0} because it is not newer than the running version {1}'],
  ['镜像不在签名 manifest 中,且没有可复核的交付包', 'the image is not in the signed manifest and there is no package to verify it against'],
  ['交付包 sha256 与签名 manifest 不符', 'the package sha256 does not match the signed manifest'],
  ['交付包里没有 {0} 的镜像 tar', 'the package has no image tar for {0}'],
  ['交付包里没有 {0}', 'the package does not contain {0}'],
  ['交付包里有 {0} 个 {1}', 'the package contains {0} copies of {1}'],
  ['镜像 tar 与交付包里的不一致', 'the image tar does not match the one in the package'],
  ['交付包无法拆包: {0}', 'could not unpack the package: {0}'],
  ['manifest 验签失败: {0}', 'manifest signature check failed: {0}'],
  ['manifest app_id 不符: {0}', 'the manifest is for another app_id: {0}'],
  ['manifest 缺 {0}', 'the manifest has no {0}'],
  ['manifest artifact sha256 必须是 64 位小写 hex', 'an artifact sha256 in the manifest is not 64 lowercase hex characters'],
  ['此 release 需要 updater 版本 >= {0},本机为 {1}。请从客户控制台下载更新的 rst-update.sh 后重试。', 'This release needs updater version {0} or later (this host has {1}). Download a newer rst-update.sh from the customer console, then try again.'],
  ['release 提示缺 manifest_url', 'the release offer has no manifest_url'],
  ['release {0} 不比运行中的 {1} 新', 'release {0} is not newer than the running version {1}'],
  ['构件 {0} 不在签名 manifest 中', 'artifact {0} is not in the signed manifest'],
  ['{0} 构件 sha256 不符', 'the {0} artifact does not match its sha256'],
  ['tar 归档不完整:成员内容在流结束前被截断', 'the tar archive is incomplete'],
]

/** 脚本在取不到值时填的占位词 */
const VALUES: Readonly<Record<string, string>> = { 无: 'none', 未知: 'unknown' }

const PATTERNS = TEMPLATES.map(([zh, en]) => ({
  re: new RegExp(
    `^${zh
      .split(/\{\d+\}/)
      .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('(.*?)')}$`,
    's'
  ),
  en,
}))

/** 不是更新文案时返回 null */
export function updateMessageToEnglish(message: string): string | null {
  for (const { re, en } of PATTERNS) {
    const m = re.exec(message)
    if (!m) continue
    return en.replace(/\{(\d+)\}/g, (_, i: string) => {
      const value = m[Number(i) + 1]
      // 插进来的也可能是一句中文（复核未通过的原因、拆包失败的原因）
      return VALUES[value] ?? updateMessageToEnglish(value) ?? value
    })
  }
  return null
}
