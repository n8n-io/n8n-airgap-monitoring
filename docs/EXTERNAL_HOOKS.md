# External hooks

To pass every stored report on to another service you host, for example a
billing or monitoring system, give n8n-airgap-monitoring a JavaScript file with
your own code. It runs once for every report the service stores, right after
the report is stored, with the report as its argument:

```js
// /hooks/forward.js
module.exports = {
  instanceReport: {
    recorded: [
      async function (report) {
        const response = await fetch("https://usage.example.internal/reports", {
          signal: this.signal,
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(report),
        });
        if (!response.ok) {
          this.logger.warn({ status: response.status, batchId: report.batchId }, "forwarding failed");
        }
      },
    ],
  },
};
```

List the file in `N8N_MONITORING_EXTERNAL_HOOK_FILES` as an absolute path.
Several files are separated by colons. Files and the functions in each
`recorded` array run one after the other, in the order listed. A file can use
CommonJS (`module.exports`) or ESM (`export default`). The files are read at
start-up: after changing one, restart the service. With the Helm chart, put
the files in `externalHooks.files`.

The service does not start when a file cannot be loaded or registers anything
other than `instanceReport.recorded`, so a typo shows up at deploy time.

Inside the function, `this.logger` writes to the service log and `this.signal`
is aborted when the function runs longer than
`N8N_MONITORING_EXTERNAL_HOOK_TIMEOUT_MS` (30 seconds by default). Pass the
signal to `fetch` so a hanging request is cancelled. The next function then
runs.

`report` is the report as stored:

| Field | Type | Description |
| --- | --- | --- |
| `id` | number | Row id, the same as in the `201` response. |
| `instanceId` | string | |
| `batchId` | string | Unique per instance. Use `instanceId` and `batchId` together to detect a report you have already received. |
| `label` | string or `null` | The instance's display label, sanitized. |
| `n8nVersion` | string | |
| `consumerId` | string or `null` | From the instance's license certificate. `null` with the write token. |
| `receivedAt` | string | ISO timestamp of when the service stored the report. |
| `dataPoints` | array | As sent by the instance: `{ kind, name, value, date? }`. |

Fields will only be added, never renamed or removed. The report never carries
the license certificate.

What your hook code can rely on, and what it must provide:

- **Each report is passed on at most once.** A failing or timed-out function,
  a restart of the service, or more than 100 reports waiting for your hooks at
  the same time means a report is not passed on, and it is not tried again.
  If the receiving service must have every report, compare what it received
  against the `batchId`s in the [report download](USER_GUIDE.md#download-the-report-with-the-api)
  from time to time.
- **The response to the n8n instance does not wait for your code**, and an
  error in it does not change the response. The error is in the service log
  with the `instanceId` and `batchId` of the report.
- **Your code runs inside the service**, with its permissions and its
  environment, including the read token. Only code you trust belongs in a hook
  file. Code that blocks, for example a long synchronous loop, or crashes the
  process stops the service from receiving reports.
- **Only what Node.js has built in is available**, for example `fetch` and
  `crypto`. npm packages are not.

## Configuration

| Variable | Required | Description |
| --- | --- | --- |
| `N8N_MONITORING_EXTERNAL_HOOK_FILES` | no | Colon-separated absolute paths of hook files. Unset: no hooks. |
| `N8N_MONITORING_EXTERNAL_HOOK_TIMEOUT_MS` | no | How long one hook function may run, in milliseconds. Defaults to `30000`. |

With the Helm chart, set `externalHooks.files` and `externalHooks.timeoutMs`
instead, see the [chart README](charts/airgap-monitoring/README.md#values).
