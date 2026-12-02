/** Mirrors apps/api/src/submissions/submissions.service.ts. */
export interface MissingInstance {
  instanceId: string
  label: string | null
  lastDay: string | null
}

export interface PendingMonth {
  month: string
  start: string
  end: string
  instances: number
  complete: number
  missing: MissingInstance[]
  consumerIds: string[]
}

export interface Submission {
  month: string
  submittedAt: string
}

export interface UpcomingMonth {
  month: string
  start: string
  end: string
  pendingFrom: string
  instances: number
  collectedUpTo: string | null
}

export interface SubmissionsOverview {
  pending: PendingMonth[]
  upcoming: UpcomingMonth[]
  submitted: Submission[]
  /**
   * Where Submit sends the data.
   * Configured via N8N_MONITORING_REPORT_DESTINATION_URL
   */
  destinationUrl: string | null
}

/**
 * How a month's report gets to n8n: sent by this page to the destination URL, or, without one,
 * downloaded by the operator and uploaded to n8n by hand.
 */
export type ReportingMode = 'browser-submit' | 'manual-download'

/** Where a month stands while Submit runs. */
export type SendState = 'sending' | 'sent' | 'failed'

/** One line of the page's month list. */
export type MonthRow =
  | { kind: 'upcoming'; month: string; upcoming: UpcomingMonth }
  | { kind: 'pending'; month: string; pending: PendingMonth }
  | { kind: 'submitted'; month: string; submittedAt: string }

/** Thrown when the service rejects the read token, so the page can ask for it again. */
export class UnauthorizedError extends Error {
  constructor() {
    super('The read token was not accepted.')
  }
}

/** The read token, kept in memory only: every page load asks for it again. */
let token = ''

export function setToken(value: string): void {
  token = value.trim()
}

/** A request to this service with the read token. */
export async function authedFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers)
  headers.set('authorization', `Bearer ${token}`)
  const response = await fetch(url, { cache: 'no-store', ...init, headers })
  if (response.status === 401) {
    throw new UnauthorizedError()
  }
  return response
}

export async function fetchOverview(): Promise<SubmissionsOverview> {
  const response = await authedFetch('/api/v1/submissions')
  if (!response.ok) {
    throw new Error(`Could not load the pending months (HTTP ${response.status}).`)
  }
  return (await response.json()) as SubmissionsOverview
}

/** The month's usage report, exactly as GET /api/v1/report serves it. */
export function reportUrl(month: string): string {
  const [year = 0, number = 1] = month.split('-').map(Number)
  const lastDay = new Date(Date.UTC(year, number, 0)).getUTCDate()
  return `/api/v1/report?start=${month}-01&end=${month}-${lastDay}`
}

export async function recordSubmission(month: string): Promise<Response> {
  return authedFetch(`/api/v1/submissions/${month}`, { method: 'POST' })
}
