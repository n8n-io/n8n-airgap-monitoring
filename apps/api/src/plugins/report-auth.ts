import { timingSafeEqual, X509Certificate } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import fp from "fastify-plugin";
import { N8N_LICENSE_ISSUER_CERT_PEM } from "../license/issuer-cert";
import { CONSUMER_ID_PATTERN, consumerIdOf, LicenseCertError, verifyLicenseCert } from "../license/license-cert";

/** Name of the body field carrying the certificate. Stripped before the body goes anywhere else. */
export const LICENSE_CERT_FIELD = "licenseCert";

/**
 * Name of the body field carrying the consumer id in token mode. Stripped in
 * both modes, so the id reaches storage only through `request.consumerId`.
 */
export const CONSUMER_ID_FIELD = "consumerId";

type Verifier = (request: FastifyRequest) => string | null;

/**
 * Authenticates a reporting n8n instance. The operator picks one of two modes
 * by whether `N8N_MONITORING_WRITE_TOKEN` is set; the choice is made once at
 * start-up and there is no mode that accepts both:
 *
 * - Token mode (variable set): the request must carry the token verbatim as
 *   `Authorization: Bearer <token>`. Certificates are not looked at, so only
 *   holders of the operator's secret can write, and the endpoint needs no
 *   network restriction beyond TLS. A UUID `consumerId` in the body is kept
 *   and stored with the report. It is a label the client asserts, trusted
 *   only because the token is. Any other value is stored as null.
 * - Certificate mode (variable unset): the request must carry the instance's
 *   n8n license certificate as `licenseCert` in the body. Possession of a
 *   certificate n8n issued is the check. The verified payload's `consumerId`
 *   is kept and stored with the report. Nothing else from
 *   the payload is read. Any licensee's certificate passes, so the endpoint
 *   must be reachable only by the operator's own instances.
 *
 * The certificate travels in the body, not a header, because a real one is
 * about 7 KB and grows with every feature flag, which sits too close to the
 * 8 KB per-header default of common reverse proxies.
 *
 * Trust for certificates is the embedded n8n license CA. Tests replace it with
 * a mock CA via `TEST_LICENSE_ISSUER_CERT`, honoured only under
 * `NODE_ENV=test`, the same mechanism ai-assistant-service uses. The
 * production image bakes `NODE_ENV=production`, so the variable is inert on a
 * deployed container.
 */
export default fp(
  async (fastify: FastifyInstance) => {
    const { writeToken } = fastify.config;
    const verify: Verifier = writeToken !== undefined ? bearerVerifier(writeToken) : certificateVerifier();

    fastify.decorateRequest("consumerId", null);

    /**
     * Runs as `preValidation`, so the body is parsed but the route schema has
     * not seen it yet: a bad credential gets 401 before a malformed report gets
     * 400, and an unauthenticated caller learns nothing about the schema.
     */
    async function authenticateReport(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
      request.consumerId = verify(request);

      // The service persists the whole report object, so a certificate must
      // not still be in it, in either mode. The route schema would strip it
      // too, but a second write path must not depend on that. The consumer id
      // goes the same way: the only path to storage is `request.consumerId`,
      // so a body value cannot override the certificate's.
      if (isRecord(request.body)) {
        delete request.body[LICENSE_CERT_FIELD];
        delete request.body[CONSUMER_ID_FIELD];
      }
    }

    function bearerVerifier(expected: string): Verifier {
      return (request) => {
        const presented = bearerTokenOf(request);
        if (presented === undefined) {
          throw fastify.httpErrors.unauthorized("Missing write token");
        }
        if (!tokensEqual(presented, expected)) {
          // The presented value is never logged.
          request.log.warn({ code: "BAD_TOKEN" }, "Rejected write token");
          throw fastify.httpErrors.unauthorized("Invalid write token");
        }

        return bodyConsumerIdOf(request);
      };
    }

    /**
     * The token is the credential, so the body's `consumerId` is only a
     * grouping label. A bad one is stored as null rather than rejected: n8n
     * drops a report for good on 400, and losing usage data over a label is
     * worse than an unlabelled row. Stored verbatim, as in certificate mode.
     */
    function bodyConsumerIdOf(request: FastifyRequest): string | null {
      if (!isRecord(request.body) || !(CONSUMER_ID_FIELD in request.body)) return null;

      const value = request.body[CONSUMER_ID_FIELD];
      if (typeof value === "string" && CONSUMER_ID_PATTERN.test(value)) return value;

      // Like the certificate failures, only the code is logged, not the value.
      request.log.warn({ code: "CONSUMER_ID_INVALID" }, "Ignored consumerId that is not a UUID");
      return null;
    }

    function certificateVerifier(): Verifier {
      const testCert = process.env.NODE_ENV === "test" ? process.env.TEST_LICENSE_ISSUER_CERT : undefined;
      const issuer = new X509Certificate(testCert || N8N_LICENSE_ISSUER_CERT_PEM);

      return (request) => {
        const body: unknown = request.body;
        if (!isRecord(body)) {
          throw fastify.httpErrors.unauthorized("Missing license certificate");
        }

        const cert = body[LICENSE_CERT_FIELD];
        if (typeof cert !== "string" || cert.length === 0) {
          throw fastify.httpErrors.unauthorized("Missing license certificate");
        }

        try {
          const payload = verifyLicenseCert(cert, issuer);
          return consumerIdOf(payload);
        } catch (error) {
          if (error instanceof LicenseCertError) {
            // The code is the only thing about the certificate that may be logged.
            request.log.warn({ code: error.code }, "Rejected license certificate");
            throw fastify.httpErrors.unauthorized("Invalid license certificate");
          }
          throw error;
        }
      };
    }

    fastify.decorate("authenticateReport", authenticateReport);
  },
  { name: "reportAuth", dependencies: ["config", "sensible"] },
);

/** The value after `Bearer `, or undefined when the header is absent or uses another scheme. */
function bearerTokenOf(request: FastifyRequest): string | undefined {
  const header = request.headers.authorization;
  if (typeof header !== "string") return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1];
}

/** Constant-time comparison, so response timing reveals nothing about the token. */
function tokensEqual(presented: string, expected: string): boolean {
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

declare module "fastify" {
  export interface FastifyRequest {
    /**
     * Set by `authenticateReport`. In certificate mode, from the verified
     * license payload. In token mode, from the body's `consumerId` when it is
     * a UUID, otherwise null (API-634).
     */
    consumerId: string | null;
  }

  export interface FastifyInstance {
    authenticateReport: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}
