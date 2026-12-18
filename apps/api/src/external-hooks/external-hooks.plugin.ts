import type { FastifyInstance } from "fastify";
import fp from "fastify-plugin";
import { ExternalHooks, INSTANCE_REPORT_RECORDED, type LoadedHook, loadHookFile } from "./external-hooks";

/**
 * Loads the files in N8N_MONITORING_EXTERNAL_HOOK_FILES at start-up. A file
 * that cannot be loaded or registers an unknown hook stops start-up: a loud
 * failed rollout is better than a hook that silently never forwards.
 */
export default fp(
  async (fastify: FastifyInstance) => {
    const { externalHookFiles, externalHookTimeoutMs } = fastify.config;

    const hooks: LoadedHook[] = [];
    for (const file of externalHookFiles) {
      const loaded = await loadHookFile(file);
      fastify.log.info({ file, hook: INSTANCE_REPORT_RECORDED, count: loaded.length }, "External hook file loaded");
      hooks.push(...loaded);
    }

    fastify.decorate(
      "externalHooks",
      new ExternalHooks(hooks, { logger: fastify.log, timeoutMs: externalHookTimeoutMs }),
    );
  },
  { name: "externalHooks", dependencies: ["config"] },
);

declare module "fastify" {
  export interface FastifyInstance {
    externalHooks: ExternalHooks;
  }
}
