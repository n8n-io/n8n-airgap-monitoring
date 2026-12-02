<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import {
  fetchOverview,
  type MonthRow,
  type ReportingMode,
  type SendState,
  type SubmissionsOverview,
  setToken,
  UnauthorizedError,
} from './api'
import MonthRowItem from './components/MonthRow.vue'
import { downloadMonth } from './download'
import { DeliveryError, sendMonth } from './send'

/** Set once the service accepted the read token; a page load starts without it. */
const authenticated = ref(false)
const tokenInput = ref('')
const loginError = ref('')
const loggingIn = ref(false)
const overview = ref<SubmissionsOverview>()
const loadError = ref('')
const actionError = ref('')
const progress = ref('')
const sending = ref(false)
const sendStates = reactive<Record<string, SendState>>({})
/** When n8n acknowledged a month in this visit, until the reload brings the server's time. */
const sentAt = reactive<Record<string, string>>({})
/** How often each month did not get to n8n in this visit. */
const deliveryFailures = reactive<Record<string, number>>({})
/**
 * A month failed again on the retry: sending from this browser may not work at all, so every
 * pending month can be downloaded and uploaded to n8n by hand instead.
 */
const downloadFallback = computed(() => Object.values(deliveryFailures).some((count) => count >= 2))
/** Months whose download is running. */
const monthsBeingDownloaded = reactive(new Set<string>())

const destinationUrl = computed(() => overview.value?.destinationUrl ?? null)
const reportingMode = computed<ReportingMode>(() =>
  destinationUrl.value === null ? 'manual-download' : 'browser-submit',
)
const pendingCount = computed(() => overview.value?.pending.length ?? 0)
const canSubmit = computed(() => destinationUrl.value !== null && pendingCount.value > 0)

const submitLabel = computed(() =>
  pendingCount.value === 1 ? 'Submit 1 month' : `Submit ${pendingCount.value} months`,
)

/** Every month in one list, newest first: the one in progress, the pending ones, the sent ones. */
const rows = computed<MonthRow[]>(() => {
  if (overview.value === undefined) {
    return []
  }
  const { upcoming, pending, submitted } = overview.value
  return [
    ...upcoming.map((month): MonthRow => ({
      kind: 'upcoming',
      month: month.month,
      upcoming: month,
    })),
    ...pending.map((month): MonthRow => ({ kind: 'pending', month: month.month, pending: month })),
    ...submitted.map((month): MonthRow => ({
      kind: 'submitted',
      month: month.month,
      submittedAt: month.submittedAt,
    })),
  ].sort((a, b) => b.month.localeCompare(a.month))
})

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Back to the token prompt, e.g. after the operator rotated the token. */
function logOut(): void {
  authenticated.value = false
  overview.value = undefined
  // After the next login the history shows the server's time for months sent in this visit.
  for (const month of Object.keys(sendStates)) {
    delete sendStates[month]
  }
  for (const month of Object.keys(sentAt)) {
    delete sentAt[month]
  }
  loginError.value = 'The read token was not accepted. Enter it again.'
}

async function load(): Promise<void> {
  try {
    overview.value = await fetchOverview()
    loadError.value = ''
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      logOut()
      return
    }
    loadError.value = messageOf(error)
  }
}

async function logIn(): Promise<void> {
  loggingIn.value = true
  loginError.value = ''
  setToken(tokenInput.value)
  try {
    overview.value = await fetchOverview()
    authenticated.value = true
    tokenInput.value = ''
  } catch (error) {
    loginError.value =
      error instanceof UnauthorizedError
        ? 'This is not the read token of this service.'
        : messageOf(error)
  } finally {
    loggingIn.value = false
  }
}

async function download(month: string): Promise<void> {
  monthsBeingDownloaded.add(month)
  actionError.value = ''
  try {
    await downloadMonth(month)
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      logOut()
      return
    }
    actionError.value = messageOf(error)
  } finally {
    monthsBeingDownloaded.delete(month)
  }
}

/** Oldest month first; stops at the first failure, which leaves that month and the later ones pending. */
async function submitAll(): Promise<void> {
  const target = destinationUrl.value
  if (target === null) {
    return
  }
  sending.value = true
  actionError.value = ''
  progress.value = ''
  for (const month of Object.keys(sendStates)) {
    delete sendStates[month]
  }

  let current = ''
  try {
    for (const month of [...(overview.value?.pending ?? [])]) {
      current = month.month
      sendStates[current] = 'sending'
      await sendMonth(month, target)
      sendStates[current] = 'sent'
      sentAt[current] = new Date().toISOString()
    }
    progress.value = 'Every pending month was sent to n8n.'
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      delete sendStates[current]
      logOut()
      return
    }
    sendStates[current] = 'failed'
    actionError.value = messageOf(error)
    if (error instanceof DeliveryError) {
      const failures = (deliveryFailures[current] ?? 0) + 1
      deliveryFailures[current] = failures
      if (failures >= 2) {
        actionError.value =
          `${error.reason} If sending keeps failing, download each pending month ` +
          'and upload it to n8n by hand.'
      }
    }
  } finally {
    // After a rejected token the page is back at the prompt, nothing to reload.
    if (authenticated.value) {
      await load()
      // Sent months are in the history now, which carries the server's own time.
      for (const [month, state] of Object.entries(sendStates)) {
        if (state === 'sent') {
          delete sendStates[month]
          delete sentAt[month]
        }
      }
    }
    // Only now: until the reload, the overview still lists the months just sent.
    sending.value = false
  }
}
</script>

<template>
  <main>
    <header class="hero">
      <p class="eyebrow">n8n Airgap monitoring</p>
      <h1>Submit usage to n8n</h1>
      <!-- Until the overview is loaded the mode is unknown, the intro text should match either case. -->
      <p v-if="!overview" class="lead">
        Report the usage of every finished month to n8n. The monitoring service itself makes no
        outbound request.
      </p>
      <p v-else-if="reportingMode === 'manual-download'" class="lead">
        Download the usage report of every finished month and upload it to n8n, together with the
        license consumer IDs shown after each download. The monitoring service itself makes no
        outbound request.
      </p>
      <p v-else class="lead">
        Sends the usage report of every finished month to n8n, exactly as this service reports it.
        The data leaves through this browser, the monitoring service itself makes no outbound
        request.
      </p>
    </header>

    <form v-if="!authenticated" class="login" @submit.prevent="logIn">
      <p>
        <label for="token">Login</label>
      </p>
      <div class="login-row">
        <input
          id="token"
          v-model="tokenInput"
          type="password"
          autocomplete="current-password"
          required
          autofocus
          :disabled="loggingIn"
        />
        <button type="submit" class="primary" :disabled="loggingIn || tokenInput.trim() === ''">
          <span v-if="loggingIn" class="spinner" aria-hidden="true"></span>
          Open
        </button>
      </div>
      <p v-if="loginError" class="banner error" role="alert">{{ loginError }}</p>
    </form>
    <p v-else-if="loadError" class="banner error" role="alert">{{ loadError }}</p>
    <p v-else-if="!overview" class="muted">Loading…</p>
    <div v-else-if="rows.length === 0" class="empty">
      <p><strong>No usage recorded yet</strong></p>
      <p class="status">
        Months show up here once your n8n instances start reporting to this monitoring service.
      </p>
    </div>
    <template v-else>
      <!-- In manual-download mode there is only an error to show here, if any. -->
      <div v-if="reportingMode === 'browser-submit' || actionError" class="actions">
        <div v-if="reportingMode === 'browser-submit'" class="action-bar">
          <button
            type="button"
            class="primary large"
            :disabled="sending || !canSubmit"
            @click="submitAll"
          >
            <span v-if="sending" class="spinner" aria-hidden="true"></span>
            {{ sending ? 'Sending…' : pendingCount === 0 ? 'Nothing to submit' : submitLabel }}
          </button>
          <p v-if="progress" class="status" role="status">{{ progress }}</p>
          <p v-else-if="pendingCount === 0 && !sending" class="status">
            Every month that can be submitted has been sent.
          </p>
        </div>
        <p v-if="actionError" class="banner error" role="alert">{{ actionError }}</p>
      </div>

      <ol class="months">
        <MonthRowItem
          v-for="row in rows"
          :key="row.month"
          :row="row"
          :state="sendStates[row.month]"
          :sent-at="sentAt[row.month]"
          :reporting-mode="reportingMode"
          :download-fallback="downloadFallback"
          :downloading="monthsBeingDownloaded.has(row.month)"
          @download="download(row.month)"
        />
      </ol>
    </template>
  </main>
</template>
