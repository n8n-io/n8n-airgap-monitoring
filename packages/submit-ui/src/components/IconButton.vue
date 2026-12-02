<script setup lang="ts">
import download from './arrow-to-bracket-down--outline-16.svg?raw'

const icons = { download } satisfies Record<string, string>

defineProps<{ icon: keyof typeof icons; label: string }>()
</script>

<template>
  <button type="button" class="icon-button" :aria-label="label" :title="label">
    <!-- Static, bundled SVG; inline so it inherits currentColor in light and dark mode. -->
    <span class="icon" aria-hidden="true" v-html="icons[icon]"></span>
  </button>
</template>

<style scoped>
/* Mirrors the n8n design-system IconButton, outline variant, medium size. */
.icon-button {
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: none;
  border-radius: 9999px;
  background: var(--surface);
  color: var(--text);
  box-shadow:
    inset 0 0 0 1px var(--border-strong),
    0 1px 2px -1px rgba(0, 0, 0, 0.1);
}

.icon-button:hover:not(:disabled) {
  background: color-mix(in srgb, var(--surface), light-dark(black, white) 5%);
}

.icon-button:active:not(:disabled) {
  background: color-mix(in srgb, var(--surface), light-dark(black, white) 10%);
}

.icon :deep(svg) {
  display: block;
  width: 16px;
  height: 16px;
}
</style>
