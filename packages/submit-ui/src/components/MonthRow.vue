<script setup lang="ts">
import { computed, ref } from 'vue'
import type { MissingInstance, MonthRow, PendingMonth, ReportingMode, SendState } from '../api'
import { formatDateTime, formatDay, formatMonth } from '../format'
import IconButton from './IconButton.vue'

const props = defineProps<{
  row: MonthRow
  reportingMode: ReportingMode
  /** Only in browser-submit mode: where the month stands while Submit runs. */
  state?: SendState
  sentAt?: string
  /** In browser-submit mode: sending failed repeatedly, so pending months can be downloaded too. */
  downloadFallback?: boolean
  /** The month's download is running. */
  downloading?: boolean
}>()

const emit = defineEmits<{ download: [] }>()

const manual = computed(() => props.reportingMode === 'manual-download')

/** Only finished months: an unfinished one would be a partial report. */
const canDownload = computed(() =>
  manual.value
    ? props.row.kind !== 'upcoming'
    : props.downloadFallback === true && props.row.kind === 'pending',
)

/** Shown once the operator downloads the month: n8n asks for the ids along with the file. */
const showConsumerIds = ref(false)

function download(): void {
  showConsumerIds.value = true
  emit('download')
}

type Status = 'upcoming' | 'pending' | SendState

const status = computed<Status>(
  () => props.state ?? (props.row.kind === 'submitted' ? 'sent' : props.row.kind),
)

const statusText: Record<Status, string> = {
  upcoming: 'In progress',
  pending: 'Pending',
  sending: 'Sending…',
  sent: 'Sent',
  failed: 'Not sent',
}

const rowClass = computed(() => {
  if (!manual.value) {
    return `status-${status.value}`
  }
  return props.row.kind === 'upcoming' ? 'status-upcoming' : undefined
})

const deliveredAt = computed(
  () => props.sentAt ?? (props.row.kind === 'submitted' ? props.row.submittedAt : undefined),
)

function completeText({ complete, instances }: PendingMonth): string {
  return `${complete} of ${instances} ${instances === 1 ? 'instance' : 'instances'} reported the whole month`
}

function nameOf(instance: MissingInstance): string {
  return instance.label ?? instance.instanceId.slice(0, 12)
}

function lastDayText(instance: MissingInstance): string {
  return instance.lastDay === null ? 'no daily data this month' : `data up to ${instance.lastDay}`
}
</script>

<template>
  <li :class="rowClass">
    <span class="dot" aria-hidden="true"></span>
    <div class="body">
      <div class="content">
        <div class="title">
          <strong>{{ formatMonth(row.month) }}</strong>
          <!-- In manual mode nothing is ever sent from submit-ui, so a month has no sending status to show. -->
          <span v-if="!manual" class="pill">
            <span v-if="status === 'sending'" class="spinner small" aria-hidden="true"></span>
            {{ statusText[status] }}
          </span>
        </div>

        <p v-if="status === 'sent' && deliveredAt" class="meta">
          Delivered {{ formatDateTime(deliveredAt) }}
        </p>

        <p v-else-if="row.kind === 'upcoming'" class="meta">
          <template v-if="row.upcoming.collectedUpTo">
            Collected up to {{ formatDay(row.upcoming.collectedUpTo) }}.
          </template>
          Can be {{ manual ? 'downloaded' : 'submitted' }} from
          {{ formatDay(row.upcoming.pendingFrom) }} (UTC).
        </p>

        <template v-else-if="row.kind === 'pending'">
          <p class="meta">{{ completeText(row.pending) }}</p>
          <details v-if="row.pending.missing.length > 0" class="meta">
            <summary>Show instances that only reported until a certain day this month</summary>
            <ul class="missing">
              <li v-for="instance in row.pending.missing" :key="instance.instanceId">
                <strong>{{ nameOf(instance) }}</strong> {{ lastDayText(instance) }}
              </li>
            </ul>
          </details>
        </template>
      </div>

      <IconButton
        v-if="canDownload"
        icon="download"
        :label="`Download ${formatMonth(row.month)}`"
        :disabled="downloading"
        @click="download"
      />

      <p v-if="canDownload && showConsumerIds && row.kind === 'pending'" class="consumer-ids">
        <template v-if="row.pending.consumerIds.length > 0">
          License consumer IDs to enter when uploading this file:
          <code>{{ row.pending.consumerIds.join(', ') }}</code>
        </template>
        <template v-else>No license consumer ID was reported in this month.</template>
      </p>
    </div>
  </li>
</template>

<style scoped>
li {
  position: relative;
  padding: 0 0 8px 30px;
  list-style: none;
}

/* The timeline: one line through every row's dot. */
li::before {
  content: '';
  position: absolute;
  left: 7px;
  top: 0;
  bottom: 0;
  width: 2px;
  background: var(--track);
}

li:first-child::before {
  top: 20px;
}

li:last-child::before {
  bottom: calc(100% - 20px);
}

.dot {
  position: absolute;
  left: 2px;
  top: 14px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  border: 2px solid var(--page);
  background: var(--text-muted);
  box-shadow: 0 0 0 1px var(--track);
  transition: background 0.3s ease;
}

.body {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0 12px;
  padding: 10px 14px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface);
  transition:
    background 0.3s ease,
    border-color 0.3s ease;
}

.content {
  flex: 1;
  min-width: 0;
}

.consumer-ids {
  flex-basis: 100%;
  margin: 10px 0 2px;
  padding: 8px 12px;
  border: 1px solid var(--info);
  border-radius: 8px;
  background: var(--info-bg);
  color: var(--text);
  font-size: 0.88rem;
  overflow-wrap: anywhere;
}

.consumer-ids code {
  display: block;
  margin-top: 4px;
  font-weight: 600;
}

.title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border-radius: 999px;
  padding: 1px 10px;
  font-size: 0.8rem;
  font-weight: 600;
  white-space: nowrap;
  background: var(--track);
  color: var(--text-secondary);
  transition:
    background 0.3s ease,
    color 0.3s ease;
}

.meta {
  margin: 2px 0 0;
  color: var(--text-secondary);
  font-size: 0.88rem;
}

summary {
  cursor: pointer;
}

.missing {
  margin: 6px 0 0;
  padding: 0;
}

.missing li {
  padding: 2px 0;
  font-size: 0.86rem;
  color: var(--text);
}

.missing li::before {
  content: none;
}

.status-upcoming .body {
  background: transparent;
  border-style: dashed;
  border-color: var(--border-strong);
}

.status-pending .dot {
  background: var(--warning);
}

.status-pending .pill {
  background: var(--warning-bg);
  color: var(--warning-text);
}

.status-sending .dot {
  background: var(--info);
}

.status-sending .pill {
  background: var(--info-bg);
  color: var(--info-text);
}

.status-sent .dot {
  background: var(--good);
}

.status-sent .pill {
  background: var(--good-bg);
  color: var(--good-text);
}

.status-failed .dot {
  background: var(--critical);
}

.status-failed .pill {
  background: var(--critical-bg);
  color: var(--critical-text);
}

.status-failed .body {
  border-color: var(--critical);
}

@media (prefers-reduced-motion: reduce) {
  .dot,
  .body,
  .pill {
    transition: none;
  }
}
</style>
