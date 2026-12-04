import { Writable } from "node:stream";
import { afterEach, describe, expect, test, vi } from "vitest";
import { build } from "../test-utils/build-app";
import { buildContainer, generateMockLicense } from "../test-utils/mock-license";

const URL = "/api/v1/instance-reports";

const report = {
  instanceId: "instance-1",
  batchId: "batch-1",
  n8nVersion: "1.99.0",
  dataPoints: [{ kind: "cumulative", name: "activeWorkflows", value: 1 }],
  licenseCert: generateMockLicense(),
};

// The plugin reads both variables when it registers, so each test stubs them
// before build(). unstubAllEnvs restores whatever was set before the stub,
// so the file does not depend on when build-app.ts assigns the cert.
afterEach(() => {
  vi.unstubAllEnvs();
});

test("trusts the test CA under NODE_ENV=test", async () => {
  const app = await build();

  const res = await app.inject({ method: "POST", url: URL, payload: report });
  expect(res.statusCode).toBe(201);
});

// The production image bakes NODE_ENV=production. Setting the variable on a
// deployed container must change nothing.
test("ignores TEST_LICENSE_ISSUER_CERT outside NODE_ENV=test", async () => {
  vi.stubEnv("NODE_ENV", "production");
  const app = await build();

  const res = await app.inject({ method: "POST", url: URL, payload: report });
  expect(res.statusCode).toBe(401);
});

// A test run that lost the variable must not quietly fall back to accepting
// only real certificates while mock ones fail: the fixture is the mock CA.
test("uses the embedded n8n CA when TEST_LICENSE_ISSUER_CERT is unset", async () => {
  vi.stubEnv("TEST_LICENSE_ISSUER_CERT", undefined);
  const app = await build();

  const res = await app.inject({ method: "POST", url: URL, payload: report });
  expect(res.statusCode).toBe(401);
});

// Certificate mode is the default, and in it a bearer header is not a
// credential at all: it is neither checked nor a substitute for the
// certificate.
test("ignores bearer headers in certificate mode", async () => {
  const app = await build();
  expect(app.config.writeToken).toBeUndefined();

  const { licenseCert: _omitted, ...bare } = report;
  const headers = { authorization: "Bearer anything" };

  const withoutCert = await app.inject({ method: "POST", url: URL, headers, payload: bare });
  expect(withoutCert.statusCode).toBe(401);
  expect(withoutCert.json()).toMatchObject({ message: "Missing license certificate" });

  const withCert = await app.inject({ method: "POST", url: URL, headers, payload: report });
  expect(withCert.statusCode).toBe(201);
});

test("rejects a certificate whose consumerId is not a UUID and logs only the code", async () => {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(String(chunk));
      callback();
    },
  });
  const app = await build({ logger: { level: "warn", stream } });
  const consumerId = "not-a-uuid";
  const licenseCert = buildContainer(JSON.stringify({ consumerId }));

  const res = await app.inject({
    method: "POST",
    url: URL,
    payload: { ...report, licenseCert },
  });

  expect(res.statusCode).toBe(401);
  expect(res.json()).toMatchObject({ message: "Invalid license certificate" });
  expect(res.body).not.toContain(consumerId);
  expect(res.body).not.toContain(licenseCert);

  const logged = lines.join("");
  expect(logged).toContain('"code":"PAYLOAD_INVALID"');
  expect(logged).not.toContain(consumerId);
  expect(logged).not.toContain(licenseCert);
  expect(await app.dataSource.query("SELECT COUNT(*) AS count FROM instance_reports")).toEqual([{ count: 0 }]);
});

test("stores the certificate consumerId", async () => {
  const app = await build();
  const consumerId = "11111111-1111-4111-8111-111111111111";

  const res = await app.inject({
    method: "POST",
    url: URL,
    payload: { ...report, licenseCert: generateMockLicense({ consumerId }) },
  });

  expect(res.statusCode).toBe(201);
  const [row] = (await app.dataSource.query("SELECT consumerId FROM instance_reports")) as { consumerId: string }[];
  expect(row.consumerId).toBe(consumerId);
});

// A blank value is the same as unset, so a templated `WRITE_TOKEN=` line in a
// deployment leaves the service in certificate mode rather than turning the
// empty string into a credential.
test("treats a blank write token as unset and stays in certificate mode", async () => {
  vi.stubEnv("N8N_MONITORING_WRITE_TOKEN", "   ");
  const app = await build();
  expect(app.config.writeToken).toBeUndefined();

  const res = await app.inject({
    method: "POST",
    url: URL,
    headers: { authorization: "Bearer " },
    payload: { instanceId: "x" },
  });
  expect(res.statusCode).toBe(401);
  expect(res.json()).toMatchObject({ message: "Missing license certificate" });
});

// A body value must never override the certificate, the only source in this mode.
test("ignores and strips a body consumerId in certificate mode", async () => {
  const app = await build();
  const fromCert = "11111111-1111-4111-8111-111111111111";
  const fromBody = "22222222-2222-4222-8222-222222222222";

  const res = await app.inject({
    method: "POST",
    url: URL,
    payload: { ...report, consumerId: fromBody, licenseCert: generateMockLicense({ consumerId: fromCert }) },
  });

  expect(res.statusCode).toBe(201);
  const [row] = (await app.dataSource.query("SELECT consumerId, data FROM instance_reports")) as {
    consumerId: string;
    data: string;
  }[];
  expect(row.consumerId).toBe(fromCert);
  expect(row.data).not.toContain(fromBody);
});

// Token mode: the token is the credential, and the body's consumerId is a
// label the client asserts. A bad one is stored as null, not rejected, since
// n8n drops a report for good on 400.
describe("consumerId in token mode", () => {
  const TOKEN = "test-write-token";
  const { licenseCert: _omitted, ...bare } = report;
  const consumerId = "33333333-3333-4333-8333-333333333333";

  /** The app in token mode, and what reportAuth handed to the service: the body and the consumerId. */
  async function buildInTokenMode(logger?: { level: string; stream: Writable }) {
    vi.stubEnv("N8N_MONITORING_WRITE_TOKEN", TOKEN);
    const app = await build({ logger });
    const recordReport = vi.spyOn(app.instanceReportService, "recordReport");
    const seen = () => recordReport.mock.calls.map(([body, consumerId]) => ({ body, consumerId }));
    return { app, seen };
  }

  function captureLog() {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        lines.push(String(chunk));
        callback();
      },
    });
    return { logger: { level: "warn", stream }, logged: () => lines.join("") };
  }

  const post = (app: Awaited<ReturnType<typeof build>>, payload: object, token = TOKEN) =>
    app.inject({ method: "POST", url: URL, headers: { authorization: `Bearer ${token}` }, payload });

  test("sets a UUID consumerId verbatim and strips it from the body", async () => {
    const { app, seen } = await buildInTokenMode();
    const upper = consumerId.toUpperCase();

    const res = await post(app, { ...bare, consumerId: upper });

    expect(res.statusCode).toBe(201);
    expect(seen()).toHaveLength(1);
    expect(seen()[0].consumerId).toBe(upper);
    expect(seen()[0].body).not.toHaveProperty("consumerId");
  });

  test("sets null when the field is absent, without a warning", async () => {
    const { logger, logged } = captureLog();
    const { app, seen } = await buildInTokenMode(logger);

    const res = await post(app, bare);

    expect(res.statusCode).toBe(201);
    expect(seen()[0].consumerId).toBeNull();
    expect(logged()).not.toContain("CONSUMER_ID_INVALID");
  });

  for (const [description, value] of Object.entries({
    "a string that is not a UUID": "unknown",
    "an empty string": "",
    "a number": 42,
    null: null,
  })) {
    test(`stores the report with null for ${description} and logs only the code`, async () => {
      const { logger, logged } = captureLog();
      const { app, seen } = await buildInTokenMode(logger);

      const res = await post(app, { ...bare, consumerId: value });

      expect(res.statusCode).toBe(201);
      expect(seen()[0].consumerId).toBeNull();
      expect(seen()[0].body).not.toHaveProperty("consumerId");
      expect(logged()).toContain('"code":"CONSUMER_ID_INVALID"');
      if (typeof value === "string" && value !== "") {
        expect(logged()).not.toContain(value);
      }
      const [row] = (await app.dataSource.query("SELECT consumerId FROM instance_reports")) as {
        consumerId: string | null;
      }[];
      expect(row.consumerId).toBeNull();
    });
  }

  test("rejects a wrong token before the consumerId is read", async () => {
    const { logger, logged } = captureLog();
    const { app, seen } = await buildInTokenMode(logger);

    const res = await post(app, { ...bare, consumerId: "unknown" }, "wrong");

    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ message: "Invalid write token" });
    expect(seen()).toHaveLength(0);
    expect(logged()).toContain('"code":"BAD_TOKEN"');
    expect(logged()).not.toContain("CONSUMER_ID_INVALID");
  });
});
