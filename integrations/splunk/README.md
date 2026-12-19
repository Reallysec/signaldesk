# SignalDesk Alert Action for Splunk

A Splunk custom alert action (app id `signaldesk_alert`) that sends search results to
SignalDesk as alerts and tickets. Works with Splunk Enterprise 9.x / 10.x and Splunk
Enterprise Security (listed as an Adaptive Response action).

Splunk's built-in Webhook action cannot send an `Authorization` header, so SignalDesk
rejects it with 401. This app sends the same payload shape with the API key in the header.

## Install

Package the app and install it on the search head (Apps → Manage Apps → Install app from file):

```bash
cd integrations/splunk
tar czf signaldesk_alert-1.1.0.tgz signaldesk_alert
```

Restart Splunk when prompted.

## Configure

1. In SignalDesk, create a webhook config (or an API key with the `alerts:ingest` scope) and copy the key.
2. In Splunk, open the app setup page: `/app/signaldesk_alert/signaldesk_setup`
   (or Apps → Manage Apps → SignalDesk Alert Action → Set up).
3. Enter the SignalDesk URL (e.g. `https://signaldesk.example.com`) and the API key, then Save.

The key is stored encrypted in Splunk's credential store (`storage/passwords`, realm
`signaldesk`). The URL and TLS setting live in `alert_actions.conf` of the app.

Without the setup page, the same can be done over REST:

```bash
curl -k -u admin https://<splunk>:8089/servicesNS/nobody/signaldesk_alert/configs/conf-alert_actions/signaldesk \
  -d param.base_url=https://signaldesk.example.com
curl -k -u admin https://<splunk>:8089/servicesNS/nobody/signaldesk_alert/storage/passwords \
  -d realm=signaldesk -d name=api_key -d password=<key>
```

## Use

- **Saved search / alert**: Trigger Actions → Add Actions → *Send to SignalDesk*.
- **Splunk ES correlation search**: Adaptive Response Actions → *Send to SignalDesk*.
- **Splunk ES notable**: Actions → Run Adaptive Response Actions → *Send to SignalDesk*.
- **Ad hoc**: `... | sendalert signaldesk`

Trigger mode decides what is sent:

| Trigger | Sent |
|---|---|
| For each result | the triggering result, once per result |
| Once | every result row, one request each, up to `max_results` (default 100) |

## Permissions

The action reads the API key with the session of the alert owner. That role needs the
`list_storage_passwords` capability; otherwise the action fails with
`cannot read the SignalDesk API key (HTTP 403)`.

## Settings

| `alert_actions.conf` | Default | Meaning |
|---|---|---|
| `param.base_url` | — | SignalDesk base URL |
| `param.verify_tls` | `1` | Verify the SignalDesk TLS certificate |
| `param.timeout` | `15` | Seconds per request |
| `param.max_results` | `100` | Row cap when the alert triggers once |

Requests that get HTTP 429, 502, 503 or 504 are retried with backoff (2 s, then 4 s), 3 attempts in total. Other
errors are not retried. A failed row is logged and the remaining rows are still sent; the
action exits non-zero if any row failed.

## Troubleshooting

Messages from the action are in `splunkd.log`:

```
index=_internal sourcetype=splunkd component=sendmodalert action=signaldesk
```

| Message | Cause |
|---|---|
| `SignalDesk URL is not set` | Setup page not saved |
| `cannot read the SignalDesk API key (HTTP 404)` | Key not saved on the setup page |
| `cannot read the SignalDesk API key (HTTP 403)` | Alert owner lacks `list_storage_passwords` |
| `SignalDesk returned HTTP 401` | Wrong or revoked key |
| `cannot reach SignalDesk` | Network / firewall / TLS between the search head and SignalDesk |
