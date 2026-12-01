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
