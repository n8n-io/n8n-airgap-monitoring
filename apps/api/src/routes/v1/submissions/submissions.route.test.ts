import { afterEach, expect, test, vi } from "vitest";
import { build } from "../../../test-utils/build-app";
import { insertRow } from "../../../test-utils/insert-row";

const URL = "/api/v1/submissions";
const READ = { authorization: "Bearer test-read-token" };

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

test.each([
  ["GET", URL],
  ["POST", `${URL}/2026-09`],
] as const)("%s %s rejects a request without a bearer token", async (method, url) => {
  const app = await build();

  const res = await app.inject({ method, url });

  expect(res.statusCode).toBe(401);
});

test.each([
  ["a wrong token", "Bearer nope"],
  ["the write token", "Bearer test-write-token"],
])("rejects %s", async (_name, authorization) => {
  const app = await build();

  const res = await app.inject({ method: "GET", url: URL, headers: { authorization } });

  expect(res.statusCode).toBe(401);
});

test("serves the overview with the read token", async () => {
  const app = await build();

  const res = await app.inject({ method: "GET", url: URL, headers: READ });

  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ pending: [], upcoming: [], submitted: [], destinationUrl: null });
});

test("sorts months into submitted, pending and upcoming", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-05T12:00:00.000Z"));
  const app = await build();
  for (const [batchId, date, receivedAt] of [
    ["batch-1", "2026-08-31", "2026-09-01T00:00:00.000Z"],
    ["batch-2", "2026-09-30", "2026-10-01T00:00:00.000Z"],
    ["batch-3", "2026-10-04", "2026-10-05T00:00:00.000Z"],
  ]) {
    await insertRow(app, {
      instanceId: "instance-1",
      batchId,
      dataPoints: [{ kind: "daily", name: "billableExecutions", value: 1, date }],
      receivedAt,
    });
  }
  await app.inject({ method: "POST", url: `${URL}/2026-08`, headers: READ });

  const res = await app.inject({ method: "GET", url: URL, headers: READ });

  expect(res.json()).toEqual({
    submitted: [{ month: "2026-08", submittedAt: "2026-10-05T12:00:00.000Z" }],
    pending: [
      {
        month: "2026-09",
        start: "2026-09-01",
        end: "2026-09-30",
        instances: 1,
        complete: 1,
        missing: [],
        consumerIds: [],
      },
    ],
    upcoming: [
      {
        month: "2026-10",
        start: "2026-10-01",
        end: "2026-10-31",
        pendingFrom: "2026-11-02",
        instances: 1,
        collectedUpTo: "2026-10-04",
      },
    ],
    destinationUrl: null,
  });
});

test("lists the instances that did not deliver a pending month's last day", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-05T12:00:00.000Z"));
  const app = await build();
  await insertRow(app, {
    instanceId: "complete",
    batchId: "batch-1",
    dataPoints: [{ kind: "daily", name: "billableExecutions", value: 1, date: "2026-09-30" }],
    receivedAt: "2026-10-01T00:00:00.000Z",
  });
  await insertRow(app, {
    instanceId: "stopped",
    batchId: "batch-1",
    label: "staging",
    dataPoints: [{ kind: "daily", name: "billableExecutions", value: 1, date: "2026-09-12" }],
    receivedAt: "2026-09-13T00:00:00.000Z",
  });

  const res = await app.inject({ method: "GET", url: URL, headers: READ });

  expect(res.json().pending).toEqual([
    {
      month: "2026-09",
      start: "2026-09-01",
      end: "2026-09-30",
      instances: 2,
      complete: 1,
      missing: [{ instanceId: "stopped", label: "staging", lastDay: "2026-09-12" }],
      consumerIds: [],
    },
  ]);
});

test("keeps the month that just ended upcoming on the 1st, since some instance may still report on that day", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-01T12:00:00.000Z"));
  const app = await build();
  await insertRow(app, {
    instanceId: "instance-1",
    batchId: "batch-1",
    dataPoints: [{ kind: "daily", name: "billableExecutions", value: 1, date: "2026-09-29" }],
    receivedAt: "2026-09-30T00:00:00.000Z",
  });

  const res = await app.inject({ method: "GET", url: URL, headers: READ });

  expect(res.json().pending).toEqual([]);
  expect(res.json().upcoming).toEqual([
    {
      month: "2026-09",
      start: "2026-09-01",
      end: "2026-09-30",
      pendingFrom: "2026-10-02",
      instances: 1,
      collectedUpTo: "2026-09-29",
    },
    {
      month: "2026-10",
      start: "2026-10-01",
      end: "2026-10-31",
      pendingFrom: "2026-11-02",
      instances: 0,
      collectedUpTo: null,
    },
  ]);
});

test("lists a pending month's consumer ids, the same ones its report carries", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-05T12:00:00.000Z"));
  const app = await build();
  const ID_A = "aaaaaaaa-0000-4000-8000-000000000000";
  const ID_B = "bbbbbbbb-0000-4000-8000-000000000000";
  const ID_OCTOBER = "cccccccc-0000-4000-8000-000000000000";
  const daily = (date: string) => [{ kind: "daily" as const, name: "billableExecutions", value: 1, date }];
  for (const row of [
    // Swapped its license during the month.
    { instanceId: "instance-1", batchId: "batch-1", date: "2026-09-10", day: "2026-09-11", consumerId: ID_B },
    { instanceId: "instance-1", batchId: "batch-2", date: "2026-09-11", day: "2026-09-12", consumerId: ID_A },
    // A report stored without a consumer id, as unlicensed token-mode instances and rows from before the column are:
    // it must not add an entry to the list, such as null or an empty string.
    { instanceId: "instance-1", batchId: "batch-3", date: "2026-09-12", day: "2026-09-13", consumerId: null },
    // Shares a license with instance-1.
    { instanceId: "instance-2", batchId: "batch-1", date: "2026-09-10", day: "2026-09-11", consumerId: ID_A },
    // September's last day arrives in October: its data is in the month, its id is not.
    { instanceId: "instance-2", batchId: "batch-2", date: "2026-09-30", day: "2026-10-01", consumerId: ID_OCTOBER },
  ]) {
    await insertRow(app, { ...row, dataPoints: daily(row.date), receivedAt: `${row.day}T00:00:00.000Z` });
  }

  const overview = await app.inject({ method: "GET", url: URL, headers: READ });
  const report = await app.inject({
    method: "GET",
    url: "/api/v1/report?start=2026-09-01&end=2026-09-30",
    headers: READ,
  });

  const [september] = overview.json().pending;
  expect(september.consumerIds).toEqual([ID_A, ID_B]);
  const inReport = report.json().data.instances.flatMap((instance: { consumerIds: string[] }) => instance.consumerIds);
  expect(september.consumerIds).toEqual([...new Set(inReport)].sort());
});

test("hands the report destination URL to the page", async () => {
  vi.stubEnv("N8N_MONITORING_REPORT_DESTINATION_URL", "https://n8n.example.com/webhook/usage");
  const app = await build();

  const res = await app.inject({ method: "GET", url: URL, headers: READ });

  expect(res.json().destinationUrl).toBe("https://n8n.example.com/webhook/usage");
  expect(res.headers["cache-control"]).toBe("no-store");
});

test("records a month from the moment it becomes pending", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-02T00:00:00.000Z"));
  const app = await build();

  const res = await app.inject({ method: "POST", url: `${URL}/2026-09`, headers: READ });

  expect(res.statusCode).toBe(201);
  const overview = await app.inject({ method: "GET", url: URL, headers: READ });
  expect(overview.json().submitted).toEqual([{ month: "2026-09", submittedAt: "2026-10-02T00:00:00.000Z" }]);
});

test("refuses a month until the moment it becomes pending", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-01T23:59:59.999Z"));
  const app = await build();

  const res = await app.inject({ method: "POST", url: `${URL}/2026-09`, headers: READ });

  expect(res.statusCode).toBe(400);
  const overview = await app.inject({ method: "GET", url: URL, headers: READ });
  expect(overview.json().submitted).toEqual([]);
});

test("keeps the first acknowledgement when a month is recorded twice", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-05T00:00:00.000Z"));
  const app = await build();
  await app.inject({ method: "POST", url: `${URL}/2026-09`, headers: READ });

  vi.setSystemTime(new Date("2026-10-06T00:00:00.000Z"));
  const res = await app.inject({ method: "POST", url: `${URL}/2026-09`, headers: READ });

  expect(res.statusCode).toBe(201);
  const overview = await app.inject({ method: "GET", url: URL, headers: READ });
  expect(overview.json().submitted).toEqual([{ month: "2026-09", submittedAt: "2026-10-05T00:00:00.000Z" }]);
});

test("does not serve the report, which lives at /api/v1/report", async () => {
  const app = await build();

  const res = await app.inject({ method: "GET", url: `${URL}/report`, headers: READ });

  expect(res.statusCode).toBe(404);
});
