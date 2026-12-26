<p align="center">
  <img src="public/brand/signaldesk-mark.svg" width="96" height="96" alt="SignalDesk">
</p>

<h1 align="center">SignalDesk</h1>

<p align="center">
  <b>Turn alerts into tickets your SOC can close.</b><br>
  A self-hosted ticketing workspace for security operations, fed by Splunk, Elasticsearch, Wazuh and generic webhooks:<br>
  SLA timers, playbooks, AI analysis and closing reports. Core security features are never paywalled, every AI call audited.
</p>

<p align="center">
  <a href="https://github.com/reallysec/signaldesk/releases"><img src="https://img.shields.io/github/v/release/reallysec/signaldesk?label=release&color=9A3412" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-9A3412" alt="License: AGPL-3.0"></a>
  <img src="https://img.shields.io/badge/PostgreSQL-16-D9480F?logo=postgresql&logoColor=white" alt="PostgreSQL 16">
  <img src="https://img.shields.io/badge/deploy-Docker-2496ED?logo=docker&logoColor=white" alt="Deploy with Docker">
  <a href="https://reallysec.com/en/docs/signaldesk"><img src="https://img.shields.io/badge/docs-reallysec.com-343741" alt="Documentation"></a>
</p>

<p align="center">
  <b>English</b> · <a href="README.zh-CN.md">简体中文</a> · <a href="https://reallysec.com/en/docs/signaldesk">Docs</a> · <a href="https://github.com/reallysec/signaldesk/releases">Download</a> · <a href="https://github.com/reallysec/signaldesk/issues">Report an issue</a>
</p>

<p align="center">
  <img src=".github/assets/demo.gif" alt="An alert arrives, a ticket is opened automatically, AI triage suggests raising it to P1, and the analyst moves it to In Progress" width="92%">
</p>

## Why SignalDesk

- **Alerts arrive as tickets.** Point Splunk, Elasticsearch, Wazuh or any webhook at it. Duplicates are merged, related alerts are correlated to the same entity, and alert storms are suppressed before they flood the queue.
- **SLA clocks the team can trust.** Response and resolution targets per priority, business calendars, the clock paused while a ticket waits on someone else, warnings before a breach.
- **AI where it helps, on your terms.** On-demand analysis and closing reports on 11 built-in providers, any OpenAI-compatible endpoint or a local model. Every model call is audited.
- **Core security is never a paid feature.** Two-factor auth, password policy, CSRF protection, rate limiting and audit logging are all in the free Community Edition.

## Quick start

You need a Linux host with Docker Engine 24+ and Compose v2; 2 CPU cores, 4 GB of memory and 40 GB of disk are enough for a small team.

```bash
curl -fsSL https://github.com/reallysec/signaldesk/releases/latest/download/install.sh | sudo SIGNALDESK_LANG=en bash
```

The installer downloads the release bundle, verifies its checksum, installs to `/opt/signaldesk`, generates the secrets in `.env`, starts PostgreSQL, Redis and the app, and prints the first administrator's login. Open `http://<host>:3000` and sign in. `SIGNALDESK_LANG` (`en` or `zh`, default `zh`) sets the language of built-in role and SLA rule names, ticket history and emails; set it on the first install, because names already stored are not translated later. With `en`, the time zone is taken from the host; set `SIGNALDESK_TIMEZONE=Europe/Berlin` to choose another. Run it again later to upgrade; `.env` and `data/` are kept.

<details>
<summary><b>Air-gapped host</b></summary>

On a machine with internet access, download and verify the bundle without installing:

```bash
curl -fsSL https://github.com/reallysec/signaldesk/releases/latest/download/install.sh | bash -s -- --download-only
```

Copy `SignalDesk-<version>.tar.gz` to the target host, then:

```bash
tar xzf SignalDesk-<version>.tar.gz && cd SignalDesk-<version>
docker load -i SignalDesk-images-<version>.tar
cp .env.example .env        # DB_PASSWORD, REDIS_PASSWORD, JWT_SECRET (openssl rand -hex 32), the three URLs, DEFAULT_LOCALE=en, DEFAULT_TIMEZONE, SEED_*
mkdir -p data uploads backups && sudo chown -R 65532:65532 data uploads   # the container runs as UID 65532
docker compose up -d
```

</details>

<details>
<summary><b>Pull the image from GHCR instead</b></summary>

The same image is published as `ghcr.io/reallysec/signaldesk:<version>`. From this repository take [`docker-compose.release.yml`](docker-compose.release.yml) (save it as `docker-compose.yml`; the one in the repository root is the development stack) and [`deploy/bundle/.env.example`](deploy/bundle/.env.example) (save it as `.env` and fill it in), then:

```bash
mkdir -p data uploads backups && sudo chown -R 65532:65532 data uploads
docker compose pull && docker compose up -d
```

</details>

HTTPS, reverse proxy, upgrade, backup and every `.env` key: [documentation](https://reallysec.com/en/docs/signaldesk).

## Features

Everything below is in the free Community Edition, with no limit on users, tickets or alerts.

- **Ticket lifecycle**: 7-state workflow, bulk actions, comments, timeline, ticket linking, attachments (local disk or S3 / MinIO), templates, CSV export.
- **Alert ingestion**: Splunk, Elasticsearch, Wazuh and generic webhooks, with deduplication, entity correlation and storm suppression.
- **SLA and assignment**: SLA rules, breach detection and warnings, business calendars, manual, round-robin and least-loaded assignment, multi-level escalation (L1 → L2 → L3), on-call schedules with multi-layer paging.
- **AI**: automatic triage on ticket creation, on-demand analysis and AI-drafted closing reports on 11 built-in providers or any OpenAI-compatible endpoint, every call audited.
- **Collaboration**: notifications to Teams, Feishu, DingTalk, WeCom, Slack, email and webhooks, real-time in-app push, knowledge base, playbooks.
- **Access and audit**: 6 built-in roles, teams and user groups, TOTP two-factor auth, dashboards, asset CMDB, API keys, audit log.

<table>
  <tr>
    <td><img src=".github/assets/alerts.en.png" alt="Alert queue"></td>
    <td><img src=".github/assets/dashboard.en.png" alt="Dashboard"></td>
  </tr>
</table>

## Enterprise Edition

Enterprise adds the layer for automation and scale: **skill-matched and customer-owner assignment**, an **automation rule engine** with 7 trigger types, **AI investigation** and approval-gated **AI response actions**, **AI guardrail settings and quotas** and **saved and scheduled reports**, plus **SSO** (SAML, OIDC, OAuth2, LDAP), **SCIM** provisioning, **multi-tenancy** for MSSPs and **high availability** across instances. The official image serves both editions: to upgrade, import the licence in Settings › License, with no reinstall and data staying where it is (or set `RSTLIC_LICENSE_TOKEN` and restart).

<table>
  <tr>
    <td><img src=".github/assets/automation-rules.en.png" alt="Automation rules"></td>
    <td><img src=".github/assets/automation-assignment.en.png" alt="Assignment rules: skill match, least loaded, customer owner, round robin"></td>
  </tr>
</table>

<details>
<summary><b>Compare editions</b></summary>

| | Community | Enterprise |
|---|:---:|:---:|
| Everything under [Features](#features) | ✅ | ✅ |
| Staff users (customer portal users are free) | unlimited | unlimited |
| **Skill-matched and customer-owner assignment** with load scoring | — | ✅ |
| **Automation rule engine** (7 trigger types) | — | ✅ |
| AI output length cap and sensitive-word masking (configured through the API) | ✅ | ✅ |
| **AI guardrail settings page** and **per-tenant daily AI quota** | — | ✅ |
| **AI investigation** (read-only AWS / Splunk queries) and **AI response actions** (human approval, auto-rollback) | — | ✅ |
| **Saved and scheduled reports** (CSV / JSON, email subscriptions) | — | ✅ |
| In-product update channel | ✅ | ✅ |
| SSO: SAML, OIDC, OAuth2, LDAP sync | — | ✅ |
| SCIM user provisioning | — | ✅ |
| Multi-tenant / MSSP: customer tenants, tenant switching, cross-tenant views | — | ✅ |
| High availability: live updates across instances | — | ✅ |
| Support | community, optional [Technical Support](EDITIONS.md#technical-support) | priority, as agreed in your order |

Assignment scoring and rule evaluation ship as encrypted modules; decryption keys are issued per host by the licence server. A 14-day trial unlocks every Enterprise feature: [request a trial](https://reallysec.com/en/trial).

</details>

## Architecture and data boundary

<p align="center">
  <img src=".github/assets/arch.en.svg" alt="Architecture: analyst browser and alert sources into SignalDesk, which uses PostgreSQL, Redis and an uploads volume; optional outbound to the AI provider, notification channels, S3 / MinIO and the licence server" width="92%">
</p>

- Ingress: the analyst browser and the alert webhooks, both on one port (3000, or 443 behind your reverse proxy).
- Egress, all optional: the AI provider you configure, your notification channels, `license.reallysec.com` for Enterprise Edition licence heartbeats (not with an offline licence), and GitHub, from which every edition except offline-licensed installs downloads the signed release manifest once a day to check for updates; nothing is sent to Reallysec (`SIGNALDESK_UPDATE_CHECK=0` turns it off).
- Tickets, alerts and audit trail stay in your PostgreSQL; attachments on local disk or your own S3 / MinIO.
- Every login, ticket change, AI call and settings change is an audit event.

## Supported versions

| Component | Supported |
|---|---|
| Alert sources | Splunk, Elasticsearch, Wazuh, any system that can send a webhook |
| AI provider | 11 built-in (OpenAI, Anthropic, Doubao, Qwen, DeepSeek, Zhipu, Moonshot and others), any OpenAI-compatible API, self-hosted models |
| Database | PostgreSQL 16, Redis 7 (both included in the compose file) |
| Host | Linux with Docker Engine 24+ and Docker Compose v2 |

## Community

- **Questions and bugs**: open an [issue](https://github.com/reallysec/signaldesk/issues). See [SUPPORT](https://github.com/reallysec/signaldesk/blob/main/SUPPORT.md) for where to ask what.
- **Security vulnerabilities**: do not open a public issue; follow the [security policy](https://github.com/reallysec/signaldesk/security/policy).
- **Feature requests**: welcome as issues.
- **Release and security notices**: on this repository, choose Watch › Custom and tick Releases and Security alerts.
- **Pull requests**: welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). First-time contributors sign the [Contributor License Agreement](CLA.md).

## Licensing

SignalDesk is open core:

- **Community Edition** is open source under the [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0-only): free, no licence key, no user limit, including commercial use. It runs as a single instance; running several instances for high availability is an Enterprise feature. Features that are already open source stay open source; see the [commitment](EDITIONS.md#open-source-commitment).
- **Enterprise Edition** adds the commercial features listed in [EDITIONS.md](EDITIONS.md) under the [commercial license](LICENSE-COMMERCIAL.md), which also lets you use the core for your own internal operations without the AGPL's obligations (no SaaS offering beyond what a multi-tenant licence allows, no redistribution). Activated online or with an offline licence. [Request a trial](https://reallysec.com/en/trial), or manage your licences at [console.reallysec.com](https://console.reallysec.com).

"SignalDesk", "RST", "Reallysec", "斯普朗克" and the product logos are trademarks of Reallysec and are not licensed under either license; see [TRADEMARKS.md](TRADEMARKS.md). Copyright and third-party notices: [NOTICE](NOTICE), [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

© Anhui Reallysec Information Technology Ltd.
