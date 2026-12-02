import { authedFetch, reportUrl } from './api'
import { formatMonth } from './format'

/**
 * Saves one month's usage report as a JSON file, exactly as this service reports it. A plain link
 * cannot do this: the report needs the read token, which only a fetch can send.
 */
export async function downloadMonth(month: string): Promise<void> {
  const report = await authedFetch(reportUrl(month))
  if (!report.ok) {
    throw new Error(
      `Could not read the usage data for ${formatMonth(month)} from this service (HTTP ${report.status}).`,
    )
  }

  const url = URL.createObjectURL(await report.blob())
  const link = document.createElement('a')
  link.href = url
  link.download = `n8n-usage-${month}.json`
  link.click()
  // Not right away: some browsers start reading the file only after the click returns.
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
