import { Writable } from "node:stream";
import Fastify from "fastify";
import { afterEach, expect, test, vi } from "vitest";
import config from "../plugins/config";
import { writeHookFile } from "../test-utils/hook-file";
import externalHooks from "./external-hooks.plugin";

afterEach(() => {
  vi.unstubAllEnvs();
});

async function start(files: string, lines: Record<string, unknown>[] = []) {
  vi.stubEnv("N8N_MONITORING_READ_TOKEN", "read");
  vi.stubEnv("N8N_MONITORING_EXTERNAL_HOOK_FILES", files);
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(JSON.parse(chunk.toString()));
      callback();
    },
  });
  const fastify = Fastify({ logger: { level: "info", stream } });
  await fastify.register(config);
  await fastify.register(externalHooks);
  await fastify.ready();
  return fastify;
}

test("logs every loaded file with how many hooks it registered", async () => {
  const first = writeHookFile(`module.exports = { instanceReport: { recorded: [async () => {}, async () => {}] } };`);
  const second = writeHookFile(`export default { instanceReport: { recorded: [async () => {}] } };`, "hook.mjs");
  const lines: Record<string, unknown>[] = [];

  const fastify = await start(`${first}:${second}`, lines);

  expect(fastify.externalHooks).toBeDefined();
  expect(lines).toEqual([
    expect.objectContaining({
      file: first,
      hook: "instanceReport.recorded",
      count: 2,
      msg: "External hook file loaded",
    }),
    expect.objectContaining({
      file: second,
      hook: "instanceReport.recorded",
      count: 1,
      msg: "External hook file loaded",
    }),
  ]);
  await fastify.close();
});

test("stops start-up when a hook file is invalid", async () => {
  const good = writeHookFile(`module.exports = { instanceReport: { recorded: [] } };`);
  const typo = writeHookFile(`module.exports = { instanceReports: { recorded: [async () => {}] } };`);

  await expect(start(`${good}:${typo}`)).rejects.toThrow(`External hook file ${typo} registers unknown hook`);
});

test("starts without hooks when no files are configured", async () => {
  const fastify = await start("");

  expect(fastify.externalHooks).toBeDefined();
  await fastify.close();
});
