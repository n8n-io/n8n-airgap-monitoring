import bearerAuth from "@fastify/bearer-auth";
import type { FastifyPluginAsync } from "fastify";
import { isClosed } from "../../../submissions/submissions.service";

// Guarded by the read token, which the submit page asks for on every load. The page then fetches
// each month from GET /api/v1/report with the same token.

const monthParamsSchema = {
  type: "object",
  required: ["month"],
  properties: {
    // YYYY-MM, e.g. 2026-09
    month: { type: "string", pattern: "^[0-9]{4}-(0[1-9]|1[0-2])$" },
  },
};

const submissionRoutes: FastifyPluginAsync = async (fastify): Promise<void> => {
  await fastify.register(bearerAuth, {
    keys: new Set([fastify.config.readToken]),
  });

  // no-store: an authenticated answer that changes as reports arrive.
  fastify.get("/", async (_request, reply) =>
    reply.header("cache-control", "no-store").send({
      ...(await fastify.submissionService.overview()),
      destinationUrl: fastify.config.reportDestinationUrl ?? null,
    }),
  );

  /** Records n8n's acknowledgement, which the browser reports, since this service never calls out. */
  fastify.post<{ Params: { month: string } }>(
    "/:month",
    { schema: { params: monthParamsSchema } },
    async (request, reply) => {
      const { month } = request.params;
      if (!isClosed(month, new Date())) {
        throw fastify.httpErrors.badRequest("params/month must be a closed month");
      }

      await fastify.submissionService.record(month);
      return reply.code(201).send({ month });
    },
  );
};

export default submissionRoutes;
