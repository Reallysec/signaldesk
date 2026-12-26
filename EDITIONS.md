# SignalDesk Editions

[中文](./EDITIONS.zh-CN.md)

SignalDesk is open core. **Community Edition** is the open-source core: licensed
under the AGPL-3.0, free, self-hosted, with no user limit. **Enterprise Edition**
adds commercial features on the same core; a 14-day trial unlocks all of them.

The official image serves both editions, and the license decides which one you
run. Upgrading means importing a license, not migrating data or swapping images.

| | **Community** | **Enterprise** |
|---|:---:|:---:|
| Price | Free | Quote |
| Active staff users | Unlimited | Unlimited |
| Tickets & alerts | Unlimited | Unlimited |
| License | [AGPL-3.0](./LICENSE) | [Commercial](./LICENSE-COMMERCIAL.md) |
| Support | Community, with optional [Technical Support](#technical-support) | Priority, as agreed in your order |

**Jump to:** [Open-source commitment](#open-source-commitment) · [Technical Support](#technical-support) · [FAQ](#faq)

Legend: ● included · ○ not included · ◐ on the roadmap (not yet shipped)

## Ticketing & alerts

| | CE | Ent |
|---|:--:|:--:|
| Full ticket lifecycle — 7-state machine, bulk actions | ● | ● |
| Comments, timeline, ticket linking | ● | ● |
| Attachments (local disk or S3 / MinIO) | ● | ● |
| Ticket templates, CSV export, closing reports, favorites | ● | ● |
| Alert ingestion — Splunk, Elasticsearch, Wazuh, generic webhook | ● | ● |
| Alert deduplication, entity correlation, storm suppression | ● | ● |
| Public ticket intake API | ● | ● |

## SLA & assignment

| | CE | Ent |
|---|:--:|:--:|
| SLA rules, breach detection, breach warnings | ● | ● |
| Business calendars, clock pause while `PENDING` | ● | ● |
| Manual assignment, round-robin, least-loaded | ● | ● |
| Multi-level escalation (L1 → L2 → L3) with group targets | ● | ● |
| On-call schedules, cover shifts, paging with acknowledgement and MTTA, shift handovers | ● | ● |
| Multi-layer on-call paging (secondary and beyond) and the "current on-call" escalation target | ● | ● |
| Skill-matched & customer-owner assignment with load scoring | ○ | ● |
| Automation rule engine (7 trigger types) | ○ | ● |

## AI

| | CE | Ent |
|---|:--:|:--:|
| 11 built-in AI providers, plus any OpenAI-compatible endpoint | ● | ● |
| On-demand AI analysis and AI-drafted closing reports | ● | ● |
| AI call auditing | ● | ● |
| Automatic masking of card numbers, ID numbers, and credentials before data reaches the model | ● | ● |
| Automatic AI triage on ticket creation | ● | ● |
| AI output length cap (20,000 characters by default) and sensitive-word masking, configured through the API | ● | ● |
| AI guardrail settings page and per-tenant daily AI call quota | ○ | ● |
| Telegram on-call notices (one topic per ticket, messages labeled as AI) | ● | ● |
| AI investigation with read-only AWS / Splunk tools | ○ | ● |
| AI response actions — policy engine, human approval, kill switch, auto-rollback | ○ | ● |

## Collaboration & knowledge

| | CE | Ent |
|---|:--:|:--:|
| 7 notification channels — Teams, Feishu, DingTalk, WeCom, Slack, email, webhook | ● | ● |
| In-app notifications, real-time SSE push, deduplication, per-user preferences | ● | ● |
| Knowledge base with article feedback | ● | ● |
| Playbooks — attach to tickets, track step completion | ● | ● |
| Outbound webhooks with secret rotation and delivery tests | ● | ● |

## Authentication, permissions & tenancy

| | CE | Ent |
|---|:--:|:--:|
| JWT session auth, CSRF protection, rate limiting | ● | ● |
| TOTP two-factor auth, enforced MFA, password policy, token revocation | ● | ● |
| 6 built-in SOC roles (L1 / L2 / L3 / Manager / Ops Admin / Customer) | ● | ● |
| Single tenant | ● | ● |
| Teams & user groups | ● | ● |
| SSO — SAML, OIDC, OAuth2, LDAP sync | ○ | ● |
| SCIM user provisioning | ○ | ● |
| Multi-tenant / MSSP — customer tenants, tenant switching, cross-tenant views | ○ | ● |
| Custom roles & fine-grained permissions | ○ | ◐ |

**Core security is never a paid feature.** Two-factor auth, password policy, CSRF
protection, rate limiting, and audit logging are in Community Edition and will
stay there.

## Reporting, audit & operations

| | CE | Ent |
|---|:--:|:--:|
| Dashboards — statistics and trends | ● | ● |
| Audit logging, search, and export; kept 365 days by default, up to 3,650 days per tenant, or indefinitely with `RETENTION_AUDIT_LOG_DAYS=0` | ● | ● |
| Configurable retention windows for audit, AI, and notification tables | ● | ● |
| High availability — live updates synchronized across multiple app instances | ○ | ● |
| White-labeling — product name | ● | ● |
| Saved and scheduled reports — CSV / JSON, email subscriptions | ○ | ● |
| In-product update channel | ● | ● |
| Asset CMDB with criticality weighting | ● | ● |
| API key management | ● | ● |
| White-labeling — logo, theme, custom domain | ○ | ◐ |

## Open-source commitment

The capabilities below belong to Community Edition and are published under the
AGPL-3.0. We commit to the following:

1. **We will not move a feature that is already open source into Enterprise.**
2. **We will not add user, ticket, or alert limits to Community Edition, or
   require registration or online activation.**
3. **Your data is yours.** It lives only in your own database, and both editions
   use the same schema. When an Enterprise license expires or is removed, you
   land back on Community behaviour and no data is deleted. Data that only
   Enterprise features can open (customer tenants, saved reports) stays in the
   database and is available again once you renew.

| Area | Committed to open source |
|---|---|
| Tickets | 7-state machine and bulk actions, comments, timeline, ticket linking, attachments (local / S3 / MinIO), templates, CSV export, closing reports, favorites |
| Alerts | Splunk / Elasticsearch / Wazuh / generic webhook ingestion, deduplication, entity correlation, storm suppression, public ticket intake API |
| SLA & assignment | SLA rules, breach detection and warnings, business calendars, clock pause while pending, manual / round-robin / least-loaded assignment, multi-level escalation (L1 → L2 → L3) with group targets |
| On-call | Schedules, cover shifts, multi-layer paging with acknowledgement and MTTA, shift handovers |
| AI | 11 built-in providers and any OpenAI-compatible endpoint (bring your own model, nothing relayed through us), on-demand analysis, automatic triage on ticket creation, AI-drafted closing reports, call auditing, masking of outbound data, output length cap and sensitive-word masking |
| Notifications & collaboration | 7 notification channels, in-app notifications with real-time push, Telegram on-call notices, knowledge base, playbooks, outbound webhooks |
| Security | Session auth, CSRF protection, rate limiting, TOTP two-factor auth, enforced MFA, password policy, token revocation, 6 built-in roles, teams and user groups |
| Audit & operations | Audit logging, search and export, configurable retention windows (audit logs up to indefinitely), dashboards, in-product update channel, asset CMDB, API key management |
| Deployment | Single self-hosted image, Docker Compose deployment, runs air-gapped |

New features may ship in Enterprise only. If a capability has to be removed for
security reasons or because an upstream service shuts down (an AI provider or a
notification channel, for example), we will announce it one major version ahead
and remove it from both editions at the same time, except in a security emergency.

This is a statement of product policy. It does not amend either license and is
not a warranty.

## Technical Support

For teams that run Community Edition and want someone to call. **It is a service
only: it adds no features and needs no license.**

| | |
|---|---|
| Billing | Per organization, per year |
| Channel and hours | Email, 5×8 (business days in mainland China) |
| First-response target | 1 business day; 4 business hours for P1 (production down) |
| Major-version upgrade assistance | Twice a year |
| Remote assistance | 4 hours a year, for troubleshooting or configuration review |
| On-site support | On request, billed per person-day; travel and accommodation billed separately |
| Not included | Custom development, custom features, 24×7 coverage, Enterprise features |

For pricing and orders, see [reallysec.com](https://reallysec.com/en) or write to
[info@reallysec.com](mailto:info@reallysec.com). The order sets the exact scope and
terms. Enterprise Edition already includes priority support.

---

## FAQ

**Is Community Edition open source?**
Yes. Community Edition is the open-source core of SignalDesk, licensed under the
[GNU AGPL-3.0](./LICENSE) (AGPL-3.0-only). It is free of charge and free to run in
production, including commercially. The Enterprise Edition's modules are not
open source; they are licensed under the [commercial license](./LICENSE-COMMERCIAL.md),
which also lets you use the core without the AGPL's obligations for your own
internal business operations. It does not permit offering SignalDesk to third
parties as a hosted or SaaS offering (beyond the managed services a multi-tenant
license allows) or redistributing it.

**Is everything in the official image open source?**
No. The official image also contains the Enterprise modules, which stay locked
without a license and are covered by the [commercial license](./LICENSE-COMMERCIAL.md).
If you want open-source code only, build from the public source; you get the same
features as the official image without a license.

**Is there a user cap?**
No. Neither edition limits users, tickets, alerts, or notification channels.
An Enterprise license is for one organization; multi-tenant licenses for managed
service providers are quoted by the number of customer tenants.

**What does ◐ mean?**
On the roadmap, not shipped yet. We mark these explicitly rather than listing
them as available. They are not billable until they ship.

**What happens if my commercial license expires?**
Paid capabilities switch off; everything else keeps running. Skill-matched and
customer-owner assignment rules are skipped and tickets fall through to your
round-robin or least-loaded rules (or the manual queue if none match),
AI investigation stops while automatic triage and manual AI
analysis stay available, and live updates are no longer synchronized across
instances. SSO and LDAP sign-in stop and enforced SSO is lifted, so local
accounts sign in with their passwords. Saved and scheduled reports and customer
tenants cannot be opened until you renew; the built-in dashboard reports keep
working. No tickets are lost and no data is deleted. You land back on Community
Edition behaviour.

**Can I move from Community to Enterprise without downtime?**
Yes, on the official image: same image, same database, and the paid capabilities
activate when you import the license. An instance you built from source does not
contain the Enterprise modules, so first switch it to the official image of the
same version (same database, one restart), then import the license.

**Can I run Community Edition on several instances?**
Community Edition is designed for a single instance. Extra instances are not
blocked, but each one pushes only the events it produced, so users connected to
another instance do not see live updates. Synchronizing them is part of
Enterprise high availability. Any multi-instance deployment also needs
attachments on S3 / MinIO.

**Does one Enterprise license cover several instances?**
A license covers one node, the host that runs the application, unless your order
states more. High-availability nodes and separate test, staging or
disaster-recovery hosts each count as a node; to add nodes, contact
[sales](https://reallysec.com/en/contact). The license stays limited to your own
organization. Offline activation binds to a host, so each licensed offline host
gets its own activation file, issued under the same license.

**How do I hear about new versions and security fixes?**
On the [GitHub repository](https://github.com/reallysec/signaldesk), choose
Watch › Custom and tick Releases and Security alerts. It is entirely optional and
affects no feature; the product itself never reports your information to us.

**Can I run Community Edition air-gapped?**
Yes. Community Edition never contacts a license server for licensing. Its only
outbound call is a daily download of the signed release manifest from GitHub
to check for a newer version, which sends nothing to Reallysec; set `SIGNALDESK_UPDATE_CHECK=0`
to turn it off and upgrade with the delivery bundle instead. Enterprise Edition
supports offline licensing; an offline-activated install never phones home.
