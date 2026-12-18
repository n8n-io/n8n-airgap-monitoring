import { isAbsolute } from "node:path";
import type { FastifyInstance } from "fastify";
import fp from "fastify-plugin";

export interface Config {
  readToken: string;
  /**
   * Optional shared secret that selects the authentication mode for reports.
   * Set: reporting instances must present it as a bearer token and license
   * certificates are not accepted. Undefined: only license certificates are
   * accepted. See plugins/report-auth.ts.
   */
  writeToken: string | undefined;
  dbPath: string;
  /** Where the submit page sends monthly usage, provided by n8n. Undefined: the page cannot submit. */
  reportDestinationUrl: string | undefined;
  /** Absolute paths of the external hook files to load at start-up. Empty: no hooks. */
  externalHookFiles: string[];
  /** How long one hook call may run before it is aborted and the next one starts. */
  externalHookTimeoutMs: number;
}

export const DEFAULT_EXTERNAL_HOOK_TIMEOUT_MS = 30_000;

// The largest delay setTimeout honours. A larger one fires after 1 ms instead.
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

/** Colon-separated, like n8n's EXTERNAL_HOOK_FILES. Absolute, so the meaning does not depend on the working directory. */
function readExternalHookFiles(): string[] {
  const files = (process.env.N8N_MONITORING_EXTERNAL_HOOK_FILES ?? "")
    .split(":")
    .map((file) => file.trim())
    .filter((file) => file !== "");
  for (const file of files) {
    if (!isAbsolute(file)) {
      throw new Error(`N8N_MONITORING_EXTERNAL_HOOK_FILES must list absolute paths, got "${file}"`);
    }
  }
  return files;
}

function readExternalHookTimeoutMs(): number {
  const raw = process.env.N8N_MONITORING_EXTERNAL_HOOK_TIMEOUT_MS?.trim();
  if (!raw) {
    return DEFAULT_EXTERNAL_HOOK_TIMEOUT_MS;
  }
  const timeoutMs = Number(raw);
  if (!/^\d+$/.test(raw) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new Error(
      `N8N_MONITORING_EXTERNAL_HOOK_TIMEOUT_MS must be a whole number of milliseconds from 1 to ${MAX_TIMEOUT_MS}`,
    );
  }
  return timeoutMs;
}

/**
 * An http(s) URL, so a typo fails at start-up rather than on Submit.
 * `URL.canParse` alone accepts `localhost:5678/webhook`, with `localhost:` as its scheme.
 */
function readReportDestinationUrl(): string | undefined {
  const url = process.env.N8N_MONITORING_REPORT_DESTINATION_URL?.trim();
  if (!url) {
    return undefined;
  }
  const protocol = URL.parse(url)?.protocol;
  if (protocol !== "http:" && protocol !== "https:") {
    throw new Error("N8N_MONITORING_REPORT_DESTINATION_URL must be an absolute http:// or https:// URL");
  }
  return url;
}

/**
 * Reads deployment configuration from the environment.
 */
export default fp(
  async (fastify: FastifyInstance) => {
    const readToken = process.env.N8N_MONITORING_READ_TOKEN?.trim();
    if (!readToken) {
      throw new Error("N8N_MONITORING_READ_TOKEN must be set to a non-empty value");
    }

    const config: Config = {
      readToken,
      writeToken: process.env.N8N_MONITORING_WRITE_TOKEN?.trim() || undefined,
      dbPath: process.env.N8N_DB_PATH?.trim() || "./data/database.sqlite",
      reportDestinationUrl: readReportDestinationUrl(),
      externalHookFiles: readExternalHookFiles(),
      externalHookTimeoutMs: readExternalHookTimeoutMs(),
    };

    fastify.decorate("config", config);
  },
  { name: "config" },
);

declare module "fastify" {
  export interface FastifyInstance {
    config: Config;
  }
}
