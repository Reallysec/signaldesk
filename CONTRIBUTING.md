# Contributing to SignalDesk

[中文](#参与贡献)

Thanks for helping improve SignalDesk. Bug reports, feature requests, and pull
requests are all welcome.

## Before you start

- **Security issues** go to the private channel in [SECURITY.md](SECURITY.md),
  not to public issues.
- For anything bigger than a small fix, open an issue first so we can agree on
  the approach before you spend time on it.
- Enterprise Edition features are developed outside this repository. Pull
  requests here change the open-source core only.

## Development

Setup, tests, and project layout are in [docs/development.md](docs/development.md).
In short:

```bash
cp .env.example .env        # fill in DB_PASSWORD, REDIS_PASSWORD, JWT_SECRET and the two URLs
docker compose up -d postgres redis
npm ci && npm run db:generate && npm run db:migrate:deploy && npm run db:seed
npm run dev
```

Before opening a pull request, run the type check and the tests that cover your
change (`npx tsc -p tsconfig.server.json --noEmit`, `npx tsc -p tsconfig.app.json --noEmit`,
`npx vitest run <files>`). CI runs the full suite.

## Pull requests

- Keep each pull request to one change, and describe what changed, why, and how
  you tested it.
- Commit messages follow `<type>(<scope>): <description>`, where type is one of
  `feat`, `fix`, `refactor`, `docs`, `test`, `chore`, `perf`, `ci`.
- New source files start with the SPDX header used across the repository
  (`npm run spdx` adds it).
- If you used an AI tool to write part of the change, review it as your own
  work and mention it in the description.

## Contributor License Agreement

Before we can merge your first pull request, you need to sign the
[SignalDesk Contributor License Agreement](CLA.md). The CLA bot comments on
your pull request with a link; signing takes a minute and covers all your future
contributions. If you contribute for your employer, your organization signs once
(see Section 8 of the CLA).

Why a CLA: SignalDesk's core is licensed under the AGPL-3.0, and Reallysec also
offers it under a commercial license. The CLA lets us include your contribution
in both. You keep the copyright in your work.

---

## 参与贡献

欢迎提交缺陷报告、功能建议和拉取请求（PR）。

- **安全问题**请按 [SECURITY.md](SECURITY.md) 走私下渠道报告，不要发公开 issue。
- 小修小改以外的改动，请先开 issue 讨论方案。
- 企业版功能不在本仓库开发，这里的 PR 只改开源核心。
- 开发环境、测试与目录结构见 [docs/development.md](docs/development.md)。提 PR 前请跑类型检查和
  相关测试，CI 会跑全量。
- 每个 PR 只做一件事，写清改了什么、为什么、怎么测的；提交信息格式
  `<type>(<scope>): <描述>`；新源码文件带 SPDX 文件头（`npm run spdx` 会自动加）；用了 AI 工具的
  部分请当作自己的代码审过，并在描述里说明。
- **首次合并前需签署[《贡献者许可协议》](CLA.md)。** PR 下会有机器人给出签署链接，签一次即可覆盖
  以后的所有贡献；代表单位贡献的，由单位签署一次（见 CLA 第八条）。SignalDesk 核心以 AGPL-3.0 开源，
  同时以商业许可提供，CLA 让我们能在两种许可下使用你的贡献，著作权仍归你所有。
