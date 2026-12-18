import { pathToFileURL } from "node:url";
import type { FastifyBaseLogger } from "fastify";
import type { RecordedInstanceReport } from "../instance-report/instance-report.service";

/** The only hook this service fires. A file registering anything else fails start-up. */
export const INSTANCE_REPORT_RECORDED = "instanceReport.recorded";

/**
 * How many reports may be in hook processing at once. A hanging downstream
 * during an arrival burst would otherwise pile up hook calls and open sockets
 * until the pod runs out of memory. A report beyond the cap is not forwarded,
 * which at-most-once delivery already allows.
 */
export const MAX_IN_FLIGHT_REPORTS = 100;

/** `this` inside a hook. */
export interface HookContext {
  /** Tagged with the hook name, file and position. */
  logger: FastifyBaseLogger;
  /** Aborted when the hook exceeds its timeout. Pass it to `fetch` so the call is really cancelled. */
  signal: AbortSignal;
}

export type InstanceReportRecordedHook = (this: HookContext, report: RecordedInstanceReport) => unknown;

/** One function from one hook file, remembered with where it came from for the logs. */
export interface LoadedHook {
  file: string;
  index: number;
  fn: InstanceReportRecordedHook;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Loads one hook file in the shape n8n uses for its own external hooks:
 * `{ instanceReport: { recorded: [async fn, ...] } }`, exported with
 * `module.exports` (CommonJS) or `export default` (ESM).
 *
 * Throws, naming the file, when the file cannot be loaded or registers
 * anything but an array of functions under `instanceReport.recorded`. A typo
 * such as `instanceReports` would otherwise never forward anything, silently.
 */
export async function loadHookFile(file: string): Promise<LoadedHook[]> {
  const fail = (reason: string, cause?: unknown) => new Error(`External hook file ${file} ${reason}`, { cause });

  let module: { default?: unknown };
  try {
    // import(), not require(), so ESM files load too. For a CommonJS file, default is its module.exports.
    module = await import(pathToFileURL(file).href);
  } catch (error) {
    throw fail(`could not be loaded: ${error instanceof Error ? error.message : String(error)}`, error);
  }

  const exported = module.default;
  if (!isRecord(exported)) {
    throw fail("must export an object, with `module.exports = { ... }` or `export default { ... }`");
  }

  const hooks: LoadedHook[] = [];
  for (const [resource, operations] of Object.entries(exported)) {
    if (resource !== "instanceReport" || !isRecord(operations)) {
      throw fail(`registers unknown hook "${resource}"; the only hook is ${INSTANCE_REPORT_RECORDED}`);
    }
    for (const [operation, fns] of Object.entries(operations)) {
      const name = `${resource}.${operation}`;
      if (name !== INSTANCE_REPORT_RECORDED) {
        throw fail(`registers unknown hook "${name}"; the only hook is ${INSTANCE_REPORT_RECORDED}`);
      }
      if (!Array.isArray(fns) || !fns.every((fn) => typeof fn === "function")) {
        throw fail(`must register ${name} as an array of functions`);
      }
      hooks.push(...fns.map((fn: InstanceReportRecordedHook, index) => ({ file, index, fn })));
    }
  }

  return hooks;
}

/**
 * Runs the loaded hooks. Delivery is at most once: nothing is retried, and a
 * hook in flight when the process stops is dropped.
 */
export class ExternalHooks {
  readonly #hooks: (LoadedHook & { logger: FastifyBaseLogger })[];
  readonly #logger: FastifyBaseLogger;
  readonly #timeoutMs: number;
  readonly #maxInFlight: number;
  #inFlight = 0;

  constructor(hooks: LoadedHook[], options: { logger: FastifyBaseLogger; timeoutMs: number; maxInFlight?: number }) {
    this.#logger = options.logger;
    this.#timeoutMs = options.timeoutMs;
    this.#maxInFlight = options.maxInFlight ?? MAX_IN_FLIGHT_REPORTS;
    this.#hooks = hooks.map((hook) => ({
      ...hook,
      logger: options.logger.child({ hook: INSTANCE_REPORT_RECORDED, file: hook.file, index: hook.index }),
    }));
  }

  /**
   * Fires `instanceReport.recorded` in the background, after the report has
   * been committed. Returns at once and never throws, so a hook can neither
   * delay nor change the response: if it could turn a committed report into a
   * 500, n8n would retry, get 409, and the hook would never run for it.
   */
  instanceReportRecorded(report: RecordedInstanceReport): void {
    if (this.#hooks.length === 0) {
      return;
    }
    if (this.#inFlight >= this.#maxInFlight) {
      this.#logger.error(
        { hook: INSTANCE_REPORT_RECORDED, instanceId: report.instanceId, batchId: report.batchId },
        `External hooks skipped this report: ${this.#maxInFlight} reports are already being processed`,
      );
      return;
    }

    this.#inFlight++;
    void this.#runAll(report).finally(() => {
      this.#inFlight--;
    });
  }

  /** In file and array order, one after the other, as in n8n. A failing hook does not stop the next. */
  async #runAll(report: RecordedInstanceReport): Promise<void> {
    for (const hook of this.#hooks) {
      await this.#runOne(hook, report);
    }
  }

  async #runOne(hook: LoadedHook & { logger: FastifyBaseLogger }, report: RecordedInstanceReport): Promise<void> {
    const ids = { instanceId: report.instanceId, batchId: report.batchId };
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<"timedOut">((resolve) => {
      timer = setTimeout(() => resolve("timedOut"), this.#timeoutMs);
      // A pending hook must not keep the process alive on shutdown.
      timer.unref();
    });

    try {
      // A copy per call, so one hook mutating the report cannot affect the next.
      const call = (async () => {
        await hook.fn.call({ logger: hook.logger, signal: controller.signal }, structuredClone(report));
        return "done" as const;
      })();
      // race() subscribes to the call, so a rejection after the timeout is not an unhandled rejection.
      if ((await Promise.race([call, timedOut])) === "timedOut") {
        controller.abort(new DOMException(`External hook timed out after ${this.#timeoutMs} ms`, "TimeoutError"));
        hook.logger.error({ ...ids, timeoutMs: this.#timeoutMs }, "External hook timed out, its signal was aborted");
      }
    } catch (error) {
      hook.logger.error({ ...ids, err: error }, "External hook failed");
    } finally {
      clearTimeout(timer);
    }
  }
}
