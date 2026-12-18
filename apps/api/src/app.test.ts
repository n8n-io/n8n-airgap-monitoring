import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { contentSecurityPolicy } from "./content-security-policy";
import { build } from "./test-utils/build-app";

afterEach(() => {
  vi.unstubAllEnvs();
});

function createSubmitRoot() {
  const dir = mkdtempSync(join(tmpdir(), "airgap-monitoring-ui-"));
  writeFileSync(join(dir, "index.html"), "<!doctype html><title>submit</title>");
  onTestFinished(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test("sets security headers on the served submit page", async () => {
  const app = await build({ submitRoot: createSubmitRoot() });

  const res = await app.inject({ method: "GET", url: "/" });

  expect(res.statusCode).toBe(200);
  expect(res.headers["x-frame-options"]).toBe("DENY");
  expect(res.headers["content-security-policy"]).toBe(contentSecurityPolicy(undefined));
});

test("includes the report destination origin in the served page's CSP header", async () => {
  vi.stubEnv("N8N_MONITORING_REPORT_DESTINATION_URL", "https://n8n.example.com/webhook/usage");
  const app = await build({ submitRoot: createSubmitRoot() });

  const res = await app.inject({ method: "GET", url: "/" });

  expect(res.statusCode).toBe(200);
  expect(res.headers["x-frame-options"]).toBe("DENY");
  expect(res.headers["content-security-policy"]).toBe(contentSecurityPolicy("https://n8n.example.com/webhook/usage"));
});
