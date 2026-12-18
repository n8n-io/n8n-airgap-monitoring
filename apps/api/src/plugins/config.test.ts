import Fastify from "fastify";
import { afterEach, expect, test, vi } from "vitest";
import config from "./config";

afterEach(() => {
  vi.unstubAllEnvs();
});

async function load() {
  const fastify = Fastify();
  await fastify.register(config);
  await fastify.ready();
  return fastify.config;
}

function stubDestination(url: string | undefined) {
  vi.stubEnv("N8N_MONITORING_READ_TOKEN", "read");
  vi.stubEnv("N8N_MONITORING_REPORT_DESTINATION_URL", url);
}

test.each([
  ["unset", undefined],
  ["blank", "  "],
])("has no report destination when the URL is %s", async (_name, url) => {
  stubDestination(url);

  expect((await load()).reportDestinationUrl).toBeUndefined();
});

test("reads the report destination URL, trimmed", async () => {
  stubDestination(" https://n8n.example.com/webhook/usage ");

  expect((await load()).reportDestinationUrl).toBe("https://n8n.example.com/webhook/usage");
});

test.each([
  ["is not absolute", "n8n.example.com/webhook"],
  ["has no scheme but a port", "localhost:5678/webhook"],
  ["is not http(s)", "ftp://n8n.example.com/usage"],
])("refuses to start when the URL %s", async (_name, url) => {
  stubDestination(url);

  await expect(load()).rejects.toThrow(/absolute http/);
});

function stubHooks(files: string | undefined, timeoutMs?: string) {
  vi.stubEnv("N8N_MONITORING_READ_TOKEN", "read");
  vi.stubEnv("N8N_MONITORING_EXTERNAL_HOOK_FILES", files);
  vi.stubEnv("N8N_MONITORING_EXTERNAL_HOOK_TIMEOUT_MS", timeoutMs);
}

test.each([
  ["unset", undefined],
  ["blank", "  "],
])("has no external hook files when the variable is %s", async (_name, files) => {
  stubHooks(files);

  expect((await load()).externalHookFiles).toEqual([]);
});

test("reads colon-separated external hook files, trimmed, skipping empty entries", async () => {
  stubHooks(" /hooks/a.js :: /hooks/b.mjs:");

  expect((await load()).externalHookFiles).toEqual(["/hooks/a.js", "/hooks/b.mjs"]);
});

test("refuses to start when an external hook file is not an absolute path", async () => {
  stubHooks("/hooks/a.js:hooks/b.js");

  await expect(load()).rejects.toThrow(/absolute paths, got "hooks\/b.js"/);
});

test.each([
  ["unset", undefined],
  ["blank", " "],
])("defaults the external hook timeout to 30s when the variable is %s", async (_name, timeoutMs) => {
  stubHooks(undefined, timeoutMs);

  expect((await load()).externalHookTimeoutMs).toBe(30_000);
});

test("reads the external hook timeout", async () => {
  stubHooks(undefined, " 5000 ");

  expect((await load()).externalHookTimeoutMs).toBe(5000);
});

test.each(["0", "-1", "1.5", "1e3", "abc", "2147483648"])(
  "refuses to start when the external hook timeout is %j",
  async (timeoutMs) => {
    stubHooks(undefined, timeoutMs);

    await expect(load()).rejects.toThrow(/N8N_MONITORING_EXTERNAL_HOOK_TIMEOUT_MS must be a whole number/);
  },
);
