# n8n Airgap Monitoring

A central monitoring service for a fleet of n8n instances in an airgapped environment.
Many self-hosted n8n instances report usage metrics daily to one n8n-airgap-monitoring instance.
See the counterpart module in the n8n repository here: [n8n-io/n8n/instance-reporting](https://github.com/n8n-io/n8n/blob/master/packages/cli/src/modules/instance-reporting.ee/README.md)

Sequence diagrams of both flows, reporting and downloading, are in
[docs/DIAGRAMS.md](docs/DIAGRAMS.md). Design decisions are recorded as ADRs in
[docs/adr/](docs/adr/).

See also the user guide at [docs/USER_GUIDE.md](docs/USER_GUIDE.md).

## Airgap Monitoring at a glance

```mermaid
flowchart LR
    subgraph airgap["Customer's airgapped environment"]
        n1["n8n instance"]
        n2["n8n instance"]
        n3["n8n instance"]
        mon["n8n-airgap-monitoring<br/>(one replica, SQLite volume)"]
        n1 -- "daily usage report" --> mon
        n2 -- "daily usage report" --> mon
        n3 -- "daily usage report" --> mon
    end

    user(["👤 Customer employee"])
    browser["Browser<br/>(path / of n8n-airgap-monitoring)"]
    n8n["n8n server<br/>(N8N_MONITORING_REPORT_DESTINATION_URL)"]

    user --- browser

    browser -- "get monthly usage data<br/>(using N8N_MONITORING_READ_TOKEN)" --> mon
    browser -- "send monthly usage" --> n8n
```

Nothing inside the airgapped environment opens a connection to the outside.
The n8n instances report to the monitoring service, and the service only
answers requests. Once a month, a customer employee opens the submit page in a
browser that can reach both the monitoring service and n8n. The browser reads
the month's usage from the service and sends it to n8n itself.

The diagram shows three n8n instances, but the setup is the same for a single
one.

## Configuration

| Variable | Required | Description |
| --- | --- | --- |
| `N8N_MONITORING_READ_TOKEN` | yes | Bearer token required to download the usage report from `GET /api/v1/report` and to login on the form for submitting usage. The service refuses to start without it. |
| `N8N_MONITORING_REPORT_DESTINATION_URL` | yes, for sending data to n8n | The n8n URL the submit page sends monthly usage to. You get this URL from n8n. No data is ever sent to n8n automatically. |
| `N8N_MONITORING_WRITE_TOKEN` | no | Selects the authentication mode of `POST /api/v1/instance-reports`. Set: instances must present it as a bearer token and license certificates are not accepted. Unset: instances authenticate with their license certificate. |
| `N8N_DB_PATH` | no | SQLite file holding the usage events. Defaults to `./data/database.sqlite`. Point this at a mounted volume so reports survive container restarts. |

A reporting n8n instance authenticates with its n8n license certificate, or,
if you set a write token, with that token alone. See
[Reporting usage](#reporting-usage) and
[docs/AUTHORIZATION.md](docs/AUTHORIZATION.md).

## Reporting usage

Each n8n instance sets `N8N_INSTANCE_REPORTING_BASE_URL` to this service's base
URL (the instance appends `/api/v1/instance-reports` itself), then sends one
report per day. The report carries the instance's license certificate in
`licenseCert`, the same string the instance holds in `N8N_LICENSE_CERT`:

```http
POST /api/v1/instance-reports
Content-Type: application/json

{
  "instanceId": "450b5c8502c2a390dba93257bde5fe7eb39397d43d8b307e8626f9d84b19e4d2",
  "batchId": "917fbe09-1fb0-4d5b-868d-d0536237638d",
  "label": "prod",
  "n8nVersion": "1.99.0",
  "dataPoints": [
    { "kind": "cumulative", "name": "billableExecutions", "value": 87 },
    {
      "kind": "daily",
      "name": "billableExecutions",
      "value": 15234,
      "date": "2026-03-25"
    }
  ],
  "licenseCert": "<base64 n8n license certificate>"
}
```

`licenseCert` is the credential. The service checks that the certificate chains
to the n8n license CA and that its payload signature verifies, keeps the
payload's `consumerId` when it is a UUID, then drops the certificate. That id
ties the report to a customer in the license server for customer-specific UUIDs. A certificate with no UUID
`consumerId` is rejected. Expiry is not checked, so an instance whose license
has run out still reports. The certificate travels in the body rather than a
header because a real certificate is about 7 KB and sits too close to the
8 KB per-header limit of common reverse proxies. See
[adr/2026-09-21-authenticate-with-license-certificate.md](docs/adr/2026-09-21-authenticate-with-license-certificate.md)
and
[adr/2026-11-20-store-consumer-id-from-license-certificate.md](docs/adr/2026-11-20-store-consumer-id-from-license-certificate.md).

That is certificate mode, the default. If `N8N_MONITORING_WRITE_TOKEN` is set
on the service, it runs in token mode instead: every instance must send that
token as `Authorization: Bearer <token>` (set
`N8N_INSTANCE_REPORTING_AUTH_TOKEN` on the instance), `licenseCert` is left
out, and a certificate is not accepted as a credential. A licensed instance
sends its license's `consumerId` in the body instead, which the service stores
when it is a UUID; see
[adr/2026-12-04-accept-consumer-id-from-body-in-token-mode.md](docs/adr/2026-12-04-accept-consumer-id-from-body-in-token-mode.md).
Both modes are described in
[docs/AUTHORIZATION.md](docs/AUTHORIZATION.md#create-instance-report-route).

`label` is optional, human-readable, and purely cosmetic: `instanceId` remains
the identity, so relabeling an instance never splits or merges its history. It
is customer-chosen free text and should be treated as untrusted display data by any consumer.

`batchId` is generated on the reporting instance and identifies this report.
A report is immutable once sent: a retry repeats it verbatim under the same
`batchId`, pending reports are never merged or rebuilt into a new one, and an
accepted `batchId` is never sent again. That contract is what makes two
instances sharing an `instanceId` detectable — the same day reported under a
second `batchId` with a conflicting value. Repeating an accepted `batchId` is
rejected with `409 Conflict` rather than silently deduplicated. See
[adr/2026-08-26-report-envelopes-are-immutable.md](adr/2026-08-26-report-envelopes-are-immutable.md).

`dataPoints` is an open array of metric name to value, so instances can report
new metrics without a change here. Each entry is one of:

- `cumulative` — a running total maintained by the instance (e.g. lifetime
  execution count). Can regress after a customer-side DB rollback.
- `daily` — a value covering a single UTC calendar day (e.g. billable
  executions for that day), identified by the `date` it covers. Scoping to a
  day bounds the damage of a customer-side DB rollback to the affected days
  instead of corrupting a lifetime counter.

Values may be counters, percentages or decimals, and may increase or decrease
between reports.

Responses are `201` with the stored event id, `401` for a missing or invalid
credential, and `400` for a malformed report. Authentication runs
before validation, so an unauthenticated caller learns nothing about the
schema. Every report is appended as its own
event rather than overwriting the previous one, so usage history stays
auditable; a reporting UI would read the newest event per instance.

## Downloading the report

A customer downloads a JSON report of everything the service has recorded and
shares it with n8n:

```http
GET /api/v1/report
Authorization: Bearer <N8N_MONITORING_READ_TOKEN>
```

Its shape is:

```json
{
  "data": {
    "generatedAt": "2026-09-16T14:30:00.000Z",
    "airgapMonitoringVersion": "0.2.1",
    "instances": [
      {
        "instanceId": "450b5c8502c2a390dba93257bde5fe7eb39397d43d8b307e8626f9d84b19e4d2",
        "label": "prod",
        "n8nVersion": "2.40.1",
        "firstSeen": "2026-09-12T10:39:00.199Z",
        "lastReportAt": "2026-09-16T10:39:00.180Z",
        "consumerIds": ["867a53a5-f61d-46ea-8087-ca249b06528e"],
        "dataPoints": {
          "billableExecutions": [
            { "kind": "cumulative", "value": 230, "batchId": "fQnmKThPEaNxiFdR", "receivedAt": "2026-09-12T10:39:00.199Z" },
            { "kind": "daily", "date": "2026-09-11", "value": 230, "batchId": "fQnmKThPEaNxiFdR", "receivedAt": "2026-09-12T10:39:00.199Z" },
            { "kind": "cumulative", "value": 950, "batchId": "vVTe725nPq3nAIhD", "receivedAt": "2026-09-13T10:39:00.189Z" },
            { "kind": "daily", "date": "2026-09-12", "value": 720, "batchId": "vVTe725nPq3nAIhD", "receivedAt": "2026-09-13T10:39:00.189Z" }
          ]
        }
      }
    ]
  }
}
```

`dataPoints` here is a map keyed by metric name. Each key holds every
value that instance reported for that metric, oldest-first, tagged with the
`batchId` and `receivedAt` of the report that carried it.

`airgapMonitoringVersion` is the version of this service that generated the
report.

`consumerIds` on each instance lists the distinct license consumer ids stored
on the reports that instance sent in the selected UTC-day window, most recently
received first. In certificate mode the id comes from the certificate, in
token mode from the `consumerId` the instance sends. It is `[]` when none of
those reports carried one, for example from an unlicensed instance in token
mode. The id is taken from the UTC day
the report was received, not from a metric's `date`. Several ids mean the
instance authenticated with more than one license.

`?instanceId=` (comma-separated) narrows the report to those
instances; `?start=` and `?end=` (`YYYY-MM-DD`, both included) narrow it to
those days. Daily points are filtered by `date`, cumulative points by the UTC
day of `receivedAt`. A filtered report lists the applied filters in `filters`,
as a query string.

## Deployment

[`docs/charts/airgap-monitoring/`](docs/charts/airgap-monitoring/) is the
recommended Helm chart for running the service in production: one pod, one
persistent volume, hardened defaults, sized for 10,000 reporting instances. See
[README](docs/charts/airgap-monitoring/README.md) for more detail.

## Available Scripts

In the project directory, you can run:

### `pnpm dev`

To start the app in dev mode on [http://localhost:3456](http://localhost:3456).

The dev port is deliberately an unpopular one. Port 3000 is the default for a
long list of tools (Grafana among them) and a silent `EADDRINUSE` at startup
looks a lot like "the dev server didn't print its URL".

### `pnpm start`

For production mode

### `pnpm test`

Run the test cases.

### `pnpm --filter api mock-report`

Prints a schema-valid report body for posting without an n8n instance. See
[Local development](#local-development).

### `pnpm inspect --file=<report.json>`

Opens a local dashboard for a downloaded report.

## Docker

The [`Dockerfile`](Dockerfile) builds a single image containing the API and the
submit page it serves at `/`, so a deployment is one container plus one volume
for the SQLite file. There is no second process, and no CORS to configure on
this service: the page calls the API on its own origin. The browser's request
to `N8N_MONITORING_REPORT_DESTINATION_URL` is cross-origin, which n8n's side allows.

Defaults baked into the image:

| | |
| --- | --- |
| Port | `3000` |
| Data | `/data` (declared as a volume, `N8N_DB_PATH=/data/database.sqlite`) |
| User | `node` (non-root, uid 1000) |
| Health | `HEALTHCHECK` polling `/healthz` |

`N8N_MONITORING_READ_TOKEN` is deliberately **not** set. The service refuses to
boot without it, so you must supply it. `N8N_MONITORING_WRITE_TOKEN` is
optional, see [Configuration](#configuration).

### Running the image locally

`docker compose up --build` builds the image and starts it on
[http://localhost:3001](http://localhost:3001) with throwaway read and write
tokens and a named volume:

```sh
docker compose up --build          # or: docker-compose up --build
```

The host port is 3001, not 3000, since port 3000 is a popular default and often
already taken. Inside the container the API still listens on 3000.

This runs the real production image — it is not a hot-reload setup. `pnpm dev`
remains the development workflow; use compose when you want to check that the
thing you are about to ship actually works. `docker compose down -v` removes the
container and its data volume.

The compose file uses a named volume rather than a bind mount on purpose: the
container runs as `node`, and a host directory bind-mounted on macOS or Linux
generally has the wrong owner, so SQLite fails to create its WAL files.

The compose file sets a write token, so the service runs in token mode and a
report needs that token as a bearer header. See
[Local development](#local-development).

### Local development

The service runs in token mode when `N8N_MONITORING_WRITE_TOKEN` is set and in
certificate mode otherwise, so there are two ways to exercise it locally:

- **Without an n8n instance.** Post bodies from `mock-report` with the write
  token. Against compose:

  ```sh
  pnpm --filter api --silent mock-report --label demo --days 3 | \
    curl -sS -X POST localhost:3001/api/v1/instance-reports \
      -H 'authorization: Bearer dev-write-token' -H 'content-type: application/json' -d @-
  ```

  Against `pnpm dev`, start it with `N8N_MONITORING_READ_TOKEN` and
  `N8N_MONITORING_WRITE_TOKEN` set and post to port 3456 the same way. The
  [Kubernetes demo](#local-kubernetes-demo) and its backfill script use the
  write token too.
- **With a licensed n8n instance.** Start the receiver without a write token,
  point the instance at it via `N8N_INSTANCE_REPORTING_BASE_URL` and set
  nothing else; the instance brings its certificate. `mock-report` embeds a
  certificate from `N8N_LICENSE_CERT` when that variable is set, for posting
  by hand in certificate mode.

## Local Kubernetes demo

[`scripts/local-k8s-demo/`](scripts/local-k8s-demo/) runs two n8n instances and
this service in a [kind](https://kind.sigs.k8s.io/) cluster, with the instances
reporting over cluster-internal DNS so no traffic leaves the cluster. See its
[README](scripts/local-k8s-demo/README.md).

## License

This project is licensed under the [n8n Enterprise License](LICENSE_EE.md). See
[LICENSE.md](LICENSE.md) for details.

