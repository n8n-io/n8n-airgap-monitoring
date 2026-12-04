# 15. Accept the consumerId from the request body in token mode

> _This ADR was written by AI and reviewed by a human._

Date: 2026-12-04

Status: Active

Source: [API-634](https://linear.app/n8n/issue/API-634/send-consumerid-from-n8n-instance-when-write-token-auth-is-used-for)

Supersedes: in part [ADR 14](2026-11-20-store-consumer-id-from-license-certificate.md)

## Context

ADR 14 stores the `consumerId` from the verified license certificate. Token mode has no certificate, so its reports stored `NULL` and a token-mode deployment could not match a report to a customer.

The n8n instance-reporting module now sends the license's `consumerId` as a top-level body field in token mode. It omits the field when the instance has no license, which token mode allows. The value is read from the loaded license at each send, so it is the certificate's UUID.

## Decision

In token mode, we store the body's `consumerId` with the report. Certificate mode is unchanged: the certificate is the only source, and a body `consumerId` is ignored.

The write token is the credential. The body `consumerId` is a grouping label that the client asserts. Anyone with the write token can send any value. We accept this, because the token already lets its holder write any report.

The value must be a UUID, by the same rule as ADR 14, and is stored verbatim. A missing field stores `NULL`. Any other value also stores `NULL`, and the service logs `CONSUMER_ID_INVALID` at warn level, without the value. The report is still stored.

`reportAuth` deletes `consumerId` from the body in both modes. The value reaches storage only through `request.consumerId`.

## Alternatives Considered

- **Reject a value that is not a UUID with `400`.** Rejected: n8n drops a report for good on `400`. Losing usage data over a grouping label is worse than an unlabelled row.
- **Reject it with `401`.** Rejected: the credential is valid, so the status would be wrong, and the report is lost all the same.
- **Accept any string.** Rejected: the license server writes a UUID, and the same rule in both modes keeps `consumerIds` one format.
- **Accept the body value in certificate mode too.** Rejected: the certificate is the trusted source there, and a body value must not override it.

## Consequences

- New token-mode rows carry `consumerId` when the instance is licensed. Unlicensed instances, older n8n versions, and rows from before this change are `NULL` and do not appear in `consumerIds`.
- Switching a deployment from certificate mode to token mode now keeps `consumerIds` filled.
- In token mode, `consumerIds` is only as trustworthy as the write token. A token holder can claim any customer's id.
- A bad value is visible to operators only through `CONSUMER_ID_INVALID` in the log.
- No migration. The column, the export and the submissions page already handle non-null values from any mode.

## Links

RFC: [Shared unique license identifier](https://app.notion.com/p/n8n/RFC-Shared-unique-license-identifier-for-license-server-and-n8n-airgap-monitoring-reports-3f25b6e0c94f80beb3a1d5b1c021aa29)

Documentation: [AUTHORIZATION.md](../AUTHORIZATION.md), [USER_GUIDE.md](../USER_GUIDE.md)

Related ADRs: [ADR 10](2026-09-21-authenticate-with-license-certificate.md), [ADR 14](2026-11-20-store-consumer-id-from-license-certificate.md)
