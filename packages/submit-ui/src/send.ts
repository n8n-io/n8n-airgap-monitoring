import {
  authedFetch,
  type PendingMonth,
  recordSubmission,
  reportUrl,
  UnauthorizedError,
} from './api'
import { formatMonth } from './format'

/** Generous: a large fleet's month is megabytes even gzipped, and office uplinks are slow. */
const SEND_TIMEOUT_MS = 5 * 60 * 1000

const RETRY_HINT = 'The month stays pending, press Submit to retry.'

/**
 * The month did not get to n8n: no answer at all, or one that turned it down. Not thrown for a
 * 403, where n8n rejects the data itself and another way of sending it would not help.
 */
export class DeliveryError extends Error {
  /** What went wrong, without the advice to retry. */
  readonly reason: string

  constructor(reason: string) {
    super(`${reason} ${RETRY_HINT}`)
    this.reason = reason
  }
}

/**
 * Sends one month to n8n exactly as this service reports it: the report stream is gzipped on its
 * way through and never parsed or changed, so the tab holds only the compressed bytes.
 */
export async function sendMonth(pending: PendingMonth, destinationUrl: string): Promise<void> {
  const name = formatMonth(pending.month)

  const report = await authedFetch(reportUrl(pending.month))
  if (!report.ok || report.body === null) {
    throw new Error(
      `Could not read the usage data for ${name} from this service (HTTP ${report.status}).`,
    )
  }
  // Not `Content-Encoding: gzip`: n8n would unpack it into a JSON body capped at 16 MiB. As a
  // gzip file, its webhook streams the body to disk without that cap.
  const body = await new Response(report.body.pipeThrough(new CompressionStream('gzip'))).blob()

  // Keeps a query string or fragment n8n may have put in the destination URL.
  const target = new URL(destinationUrl)
  target.searchParams.set('month', pending.month)

  let response: Response
  try {
    response = await fetch(target, {
      method: 'POST',
      headers: {
        'content-type': 'application/gzip',
        // The license consumer ids in the report
        'x-n8n-consumer-ids': pending.consumerIds.join(','),
      },
      body,
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    })
  } catch (error) {
    // The browser does not say more: offline, DNS, a proxy and a blocked CORS request look alike.
    const reason =
      error instanceof DOMException && error.name === 'TimeoutError' ? 'timed out' : 'failed'
    throw new DeliveryError(
      `Sending ${name} to n8n ${reason}. Check that this browser can open ${target.origin}.`,
    )
  }

  // n8n knows the request but not its consumer ids.
  if (response.status === 403) {
    throw new Error(
      `The collected data in ${name} does not pass n8n's validation (HTTP ${response.status}). ` +
        'This usually means that your n8n instances are not actually using an airgapped license. ' +
        'Please reach out to n8n for support. The month stays pending.',
    )
  }

  // 409: n8n already has this month, e.g. its earlier answer never reached this browser.
  if (!response.ok && response.status !== 409) {
    throw new DeliveryError(`n8n did not accept ${name} (HTTP ${response.status}).`)
  }

  const notRecorded = (reason: string) =>
    new Error(
      `n8n received ${name}, but this service could not record it (${reason}). Pressing Submit again is safe.`,
    )
  let recorded: Response
  try {
    recorded = await recordSubmission(pending.month)
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      throw error
    }
    throw notRecorded('it could not be reached')
  }
  if (!recorded.ok) {
    throw notRecorded(`HTTP ${recorded.status}`)
  }
}
