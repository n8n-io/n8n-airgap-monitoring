# 15. External hooks for recorded instance reports

> _This ADR was written by AI and reviewed by a human._

Date: 2026-12-18

Status: Active

## Context

An airgapped customer wants to pass every incoming instance report on to other services they host. Until now those services had to poll `GET /api/v1/report` with the read token, which downloads the full history and has no cursor.

n8n has an [external hooks](https://docs.n8n.io/deploy/host-n8n/configure-n8n/external-hooks) mechanism for the same need: `EXTERNAL_HOOK_FILES` lists JavaScript files that are loaded at start-up and export `{ <resource>: { <operation>: [async fn, ...] } }`. A hook that throws there fails the operation that fired it.

The n8n reporter treats `409` as accepted. If a hook failure turned a stored report into a `500`, n8n would retry, get `409`, and stop, so the hook would never run for that report.

## Decision

We fire one external hook, `instanceReport.recorded`, with the files and shape n8n uses, from `N8N_MONITORING_EXTERNAL_HOOK_FILES`.

- **After the insert commits, in the background.** The route does not wait for the hooks, and nothing they do reaches the response. They do not fire on `409`, `400` or `401`.
- **At most once.** Hooks run one after the other, each with a timeout (`N8N_MONITORING_EXTERNAL_HOOK_TIMEOUT_MS`, 30 seconds by default) after which its `AbortSignal` is aborted and the next hook starts. Nothing is retried. A report arriving while 100 reports are already in hook processing is skipped and logged, so a hanging downstream during an arrival burst cannot exhaust memory or sockets. A hook in flight on shutdown is dropped. A receiver that needs every report reconciles against `GET /api/v1/report` by `batchId`.
- **A bad hook file stops start-up.** That includes a file that cannot be loaded and a file registering an unknown hook, such as `instanceReports.recorded`. Forwarding is best-effort, but a hook that silently never runs is worse than a failed rollout. Instances resend missed days for up to 30 days (ADR 11), so the outage this causes on the single replica is recoverable.
- **The payload is the envelope as stored** (`id`, `instanceId`, `batchId`, `label`, `n8nVersion`, `consumerId`, `receivedAt`, `dataPoints`), never the license certificate, copied for every hook call. It is a public contract: fields are only ever added.
- **`this` is `{ logger, signal }`.** Unlike n8n, hooks get no database access, so the schema does not become a public API.
- **Named `recorded`**, after `InstanceReportService.recordReport()`: the instance creates the envelope and this service records it. Envelopes are immutable (ADR 6), so there is no `updated` or `deleted` counterpart that `created` would suggest. `received` could be read as including rejected duplicates.

## Alternatives Considered

- **A webhook URL.** Rejected: the customer needs their own logic, not a fixed request shape, and a URL setting would grow headers, auth and payload mapping one by one.
- **n8n's semantics, a throwing hook fails the request.** Rejected for the `409` argument above.
- **At-least-once through an outbox table and retries.** Rejected for now: a table, a retry loop and a dead-letter state, for a customer who accepted reconciling via `GET /api/v1/report`.
- **A cursor on `GET /api/v1/report` (for example `?afterId=`) and polling.** At-least-once by construction and runs no foreign code, but the customer would still run a poller, which is what they wanted to replace.
- **A drain of in-flight hooks on shutdown.** Rejected: it needs a longer `--close-grace-delay` than the 500 ms of `fastify-cli` and a matching `terminationGracePeriodSeconds`, to narrow a loss at-most-once delivery already accepts.
- **npm packages for hooks.** Rejected: Node built-ins cover forwarding, and installing packages in an airgapped image is a build of its own.

## Consequences

- Hook code runs in the service process, with its permissions and environment, including the tokens. A hook that blocks the event loop or crashes the process stops ingestion. We document this; we do not isolate it.
- A hook that ignores its signal keeps running after the timeout, and the next hook runs alongside it.
- Hooks run in order per report, not across reports.
- The Helm chart takes hook files inline in `externalHooks.files`, so it can list them in the environment variable and restart the pod when they change. A ConfigMap the chart does not own is not supported.
- A new hook, for example `submission.recorded`, is a new method on `ExternalHooks` and an addition to the loader's check.

## Links

Documentation: [Forwarding reports with external hooks](../USER_GUIDE.md#forwarding-reports-with-external-hooks)

Related ADRs: `adr/2026-08-26-report-envelopes-are-immutable.md`, `adr/2026-09-24-bound-instance-report-size.md`
