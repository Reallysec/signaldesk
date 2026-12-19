/**
 * 站点身份。开一个新产品的文档站时，复制整个 docs-site 目录后只改这个文件，
 * 其余代码不含产品名、仓库地址或域名。
 *
 * 内容侧（content/docs）另行替换，见 README「开第二个站」。
 */

export const appName = 'SignalDesk';

/** 首页大标题下的一行定位 */
export const siteTagline = 'AI 原生的安全运营工作台';

/** 首页正文段落 */
export const siteDescription =
  '告警研判、工单与 AI 辅助处置，收在一个界面里。部署在你自己的环境，数据不出边界。';

/** 页面语言，影响 <html lang> */
export const siteLang = 'zh-CN';

export const gitConfig = {
  user: 'reallysec',
  repo: 'signaldesk',
  branch: 'main',
};

export const repoUrl = `https://github.com/${gitConfig.user}/${gitConfig.repo}`;

/** 首页两个主按钮，指向本产品最该先读的两页 */
export const primaryLinks = [
  { title: '快速安装', href: '/docs/install/container-install' },
  { title: '系统需求', href: '/docs/install/system-requirements' },
];

export const docsRoute = '/docs';
export const docsImageRoute = '/og/docs';
export const docsContentRoute = '/llms.mdx/docs';
