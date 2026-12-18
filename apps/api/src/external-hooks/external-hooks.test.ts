import type { FastifyBaseLogger } from "fastify";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { RecordedInstanceReport } from "../instance-report/instance-report.service";
import { resetHookCalls, writeHookFile } from "../test-utils/hook-file";
import { ExternalHooks, type InstanceReportRecordedHook, type LoadedHook, loadHookFile } from "./external-hooks";

const report: RecordedInstanceReport = {
  id: 1,
  instanceId: "instance-1",
  batchId: "batch-1",
  label: null,
  n8nVersion: "1.99.0",
  consumerId: null,
  receivedAt: "2026-12-18T02:00:00.000Z",
  dataPoints: [{ kind: "cumulative", name: "activeWorkflows", value: 7 }],
};

interface LogLine {
  level: string;
  msg: string;
  [key: string]: unknown;
}

/** A logger that keeps every line, with the bindings of the child it was written to. */
function fakeLogger() {
  const lines: LogLine[] = [];
  const make = (bindings: Record<string, unknown>): FastifyBaseLogger => {
    const write = (level: string) => (obj: object, msg: string) => lines.push({ level, ...bindings, ...obj, msg });
    return {
      info: write("info"),
      warn: write("warn"),
      error: write("error"),
      child: (more: Record<string, unknown>) => make({ ...bindings, ...more }),
    } as unknown as FastifyBaseLogger;
  };
  return { lines, logger: make({}) };
}

function loaded(...fns: InstanceReportRecordedHook[]): LoadedHook[] {
  return fns.map((fn, index) => ({ file: "/hooks/test.js", index, fn }));
}

function never(): Promise<never> {
  return new Promise(() => {});
}

describe("loadHookFile", () => {
  beforeEach(() => {
    resetHookCalls();
  });

  test("loads a CommonJS file, which can require Node built-ins", async () => {
    const file = writeHookFile(`
      const { platform } = require("node:os");
      module.exports = { instanceReport: { recorded: [async function () { globalThis.hookCalls.push(platform()); }] } };
    `);

    const hooks = await loadHookFile(file);
    await hooks[0].fn.call({} as never, report);

    expect(hooks).toHaveLength(1);
    expect(hooks[0]).toMatchObject({ file, index: 0 });
    expect(globalThis.hookCalls).toEqual([process.platform]);
  });

  test.each([
    ["an .mjs file", "hook.mjs"],
    ["a .js file with ESM syntax", "hook.js"],
  ])("loads %s with a default export", async (_name, fileName) => {
    const file = writeHookFile(
      `import { platform } from "node:os";
       export default { instanceReport: { recorded: [async () => { globalThis.hookCalls.push(platform()); }] } };`,
      fileName,
    );

    const hooks = await loadHookFile(file);
    await hooks[0].fn.call({} as never, report);

    expect(globalThis.hookCalls).toEqual([process.platform]);
  });

  test("keeps the order of the array", async () => {
    const file = writeHookFile(`module.exports = { instanceReport: { recorded: [async () => 1, async () => 2] } };`);

    expect((await loadHookFile(file)).map((hook) => hook.index)).toEqual([0, 1]);
  });

  test("accepts a file that registers no hooks", async () => {
    const file = writeHookFile(`module.exports = { instanceReport: { recorded: [] } };`);

    expect(await loadHookFile(file)).toEqual([]);
  });

  test("fails, naming the file, when it does not exist", async () => {
    await expect(loadHookFile("/does/not/exist.js")).rejects.toThrow(
      /^External hook file \/does\/not\/exist\.js could not be loaded/,
    );
  });

  test("fails, naming the file, when it throws on load", async () => {
    const file = writeHookFile(`throw new Error("boom");`);

    await expect(loadHookFile(file)).rejects.toThrow(`External hook file ${file} could not be loaded: boom`);
  });

  test.each([
    ["exports a function", `module.exports = async () => {};`, "must export an object"],
    ["has only named ESM exports", `export const instanceReport = {};`, "must export an object"],
    [
      "registers an unknown resource",
      `module.exports = { instanceReports: { recorded: [async () => {}] } };`,
      `registers unknown hook "instanceReports"`,
    ],
    [
      "registers an unknown operation",
      `module.exports = { instanceReport: { created: [async () => {}] } };`,
      `registers unknown hook "instanceReport.created"`,
    ],
    [
      "registers a function instead of an array",
      `module.exports = { instanceReport: { recorded: async () => {} } };`,
      "must register instanceReport.recorded as an array of functions",
    ],
    [
      "registers an array holding a non-function",
      `module.exports = { instanceReport: { recorded: [async () => {}, "nope"] } };`,
      "must register instanceReport.recorded as an array of functions",
    ],
  ])("fails, naming the file, when it %s", async (_name, source, reason) => {
    const file = writeHookFile(source, source.includes("export const") ? "hook.mjs" : "hook.js");

    await expect(loadHookFile(file)).rejects.toThrow(`External hook file ${file} ${reason}`);
  });
});

describe("ExternalHooks", () => {
  test("runs the hooks one after the other, in order", async () => {
    const calls: string[] = [];
    const { logger } = fakeLogger();
    const hooks = new ExternalHooks(
      loaded(
        async () => {
          calls.push("first started");
          await new Promise((resolve) => setTimeout(resolve, 10));
          calls.push("first done");
        },
        async () => {
          calls.push("second");
        },
      ),
      { logger, timeoutMs: 1000 },
    );

    hooks.instanceReportRecorded(report);

    await vi.waitFor(() => expect(calls).toEqual(["first started", "first done", "second"]));
  });

  test("returns before any hook has finished", () => {
    const { logger } = fakeLogger();
    const hooks = new ExternalHooks(loaded(never), { logger, timeoutMs: 1000 });

    expect(hooks.instanceReportRecorded(report)).toBeUndefined();
  });

  test("passes the report, a tagged logger and a signal as this", async () => {
    const seen: unknown[] = [];
    const { lines, logger } = fakeLogger();
    const hooks = new ExternalHooks(
      loaded(async function (received) {
        seen.push(received, this.signal.aborted);
        this.logger.info({ batchId: received.batchId }, "forwarded");
      }),
      { logger, timeoutMs: 1000 },
    );

    hooks.instanceReportRecorded(report);

    await vi.waitFor(() => expect(seen).toEqual([report, false]));
    expect(lines).toContainEqual({
      level: "info",
      hook: "instanceReport.recorded",
      file: "/hooks/test.js",
      index: 0,
      batchId: "batch-1",
      msg: "forwarded",
    });
  });

  test.each([
    ["throws", async () => Promise.reject(new Error("downstream is down"))],
    [
      "throws synchronously",
      () => {
        throw new Error("downstream is down");
      },
    ],
  ])("logs a hook that %s and still runs the next one", async (_name, failing) => {
    const ran: string[] = [];
    const { lines, logger } = fakeLogger();
    const hooks = new ExternalHooks(
      loaded(failing, async () => {
        ran.push("next");
      }),
      { logger, timeoutMs: 1000 },
    );

    hooks.instanceReportRecorded(report);

    await vi.waitFor(() => expect(ran).toEqual(["next"]));
    expect(lines).toContainEqual(
      expect.objectContaining({
        level: "error",
        hook: "instanceReport.recorded",
        index: 0,
        instanceId: "instance-1",
        batchId: "batch-1",
        err: expect.objectContaining({ message: "downstream is down" }),
        msg: "External hook failed",
      }),
    );
  });

  test("aborts the signal of a hook that exceeds the timeout, logs it, and runs the next one", async () => {
    const events: string[] = [];
    const { lines, logger } = fakeLogger();
    const hooks = new ExternalHooks(
      loaded(
        async function () {
          this.signal.addEventListener("abort", () => events.push(`aborted: ${this.signal.reason.name}`));
          await never();
        },
        async () => {
          events.push("next");
        },
      ),
      { logger, timeoutMs: 20 },
    );

    hooks.instanceReportRecorded(report);

    await vi.waitFor(() => expect(events).toEqual(["aborted: TimeoutError", "next"]));
    expect(lines).toContainEqual(
      expect.objectContaining({
        level: "error",
        index: 0,
        instanceId: "instance-1",
        batchId: "batch-1",
        timeoutMs: 20,
        msg: "External hook timed out, its signal was aborted",
      }),
    );
  });

  test("does not leak an unhandled rejection from a hook that fails after its timeout", async () => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    const { logger } = fakeLogger();
    const hooks = new ExternalHooks(
      loaded(async () => {
        await new Promise((resolve) => setTimeout(resolve, 40));
        throw new Error("late");
      }),
      { logger, timeoutMs: 10 },
    );

    hooks.instanceReportRecorded(report);
    await new Promise((resolve) => setTimeout(resolve, 80));
    process.off("unhandledRejection", unhandled);

    expect(unhandled).not.toHaveBeenCalled();
  });

  test("gives every hook its own copy of the report", async () => {
    const seen: unknown[] = [];
    const { logger } = fakeLogger();
    const original = structuredClone(report);
    const hooks = new ExternalHooks(
      loaded(
        async (received) => {
          received.batchId = "mutated";
          received.dataPoints.length = 0;
        },
        async (received) => {
          seen.push(received);
        },
      ),
      { logger, timeoutMs: 1000 },
    );

    hooks.instanceReportRecorded(report);

    await vi.waitFor(() => expect(seen).toEqual([original]));
    expect(report).toEqual(original);
  });

  test("skips and logs a report beyond the in-flight limit, and takes reports again once one finishes", async () => {
    const seen: string[] = [];
    let finish = () => {};
    const { lines, logger } = fakeLogger();
    const hooks = new ExternalHooks(
      loaded(async (received) => {
        seen.push(received.batchId);
        if (received.batchId === "batch-1") {
          await new Promise<void>((resolve) => {
            finish = resolve;
          });
        }
      }),
      { logger, timeoutMs: 1000, maxInFlight: 1 },
    );

    hooks.instanceReportRecorded(report);
    hooks.instanceReportRecorded({ ...report, batchId: "batch-2" });

    expect(lines).toContainEqual({
      level: "error",
      hook: "instanceReport.recorded",
      instanceId: "instance-1",
      batchId: "batch-2",
      msg: "External hooks skipped this report: 1 reports are already being processed",
    });

    finish();
    await vi.waitFor(() => {
      hooks.instanceReportRecorded({ ...report, batchId: "batch-3" });
      expect(seen).toContain("batch-3");
    });
    expect(seen).not.toContain("batch-2");
  });

  test("does nothing without hooks", () => {
    const { lines, logger } = fakeLogger();

    new ExternalHooks([], { logger, timeoutMs: 1000, maxInFlight: 0 }).instanceReportRecorded(report);

    expect(lines).toEqual([]);
  });
});
