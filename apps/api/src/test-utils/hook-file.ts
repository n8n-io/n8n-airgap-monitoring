import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";

/**
 * Writes an external hook file into its own throwaway directory and returns its
 * absolute path. Hook files run in this process, so they report back to the
 * test through `globalThis.hookCalls`.
 */
export function writeHookFile(source: string, name = "hook.js"): string {
  const dir = mkdtempSync(join(tmpdir(), "airgap-monitoring-hooks-"));
  const file = join(dir, name);
  writeFileSync(file, source);
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return file;
}

declare global {
  var hookCalls: unknown[];
}

/** Resets `globalThis.hookCalls`, where hook files written by tests record what they saw. */
export function resetHookCalls(): unknown[] {
  globalThis.hookCalls = [];
  return globalThis.hookCalls;
}
