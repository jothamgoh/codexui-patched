<template>
  <div class="appearance-setting">
    <span class="appearance-setting-label">
      <SunMoon class="appearance-setting-icon" aria-hidden="true" />
      <span id="appearance-setting-title">Appearance</span>
    </span>
    <div class="appearance-setting-options" role="radiogroup" aria-labelledby="appearance-setting-title">
      <button
        v-for="option in THEME_PREFERENCES"
        :key="option"
        type="button"
        role="radio"
        class="appearance-setting-option"
        :aria-checked="option === modelValue"
        :title="option === 'system' ? 'Follow this device’s light or dark setting' : undefined"
        @click="emit('update:modelValue', option)"
      >
        {{ THEME_PREFERENCE_LABELS[option] }}
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { SunMoon } from '@lucide/vue'
import { THEME_PREFERENCE_LABELS, THEME_PREFERENCES, type ThemePreference } from '../../utils/themePreference'

/** Light, Dark or System, one tap each, as in Claude Duet's Appearance setting. */
defineProps<{ modelValue: ThemePreference }>()

const emit = defineEmits<{ 'update:modelValue': [value: ThemePreference] }>()
</script>

<style scoped>
.appearance-setting {
  display: flex;
  min-height: 44px;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 10px;
  padding: 4px 10px;
  color: var(--text-primary);
}

.appearance-setting-label {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  font-size: 14px;
  line-height: 20px;
}

.appearance-setting-icon {
  width: 18px;
  height: 18px;
  flex: none;
  color: var(--text-secondary);
}

.appearance-setting-options {
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  border-radius: var(--radius-pill);
  background: var(--surface-hover);
}

.appearance-setting-option {
  min-height: 28px;
  padding: 0 10px;
  border-radius: var(--radius-pill);
  color: var(--text-secondary);
  font-size: 12.5px;
  font-weight: 500;
  transition: background-color 160ms ease, color 160ms ease;
}

.appearance-setting-option:hover {
  color: var(--text-primary);
}

.appearance-setting-option[aria-checked='true'] {
  background: var(--surface-card);
  box-shadow: 0 1px 2px rgba(20, 20, 19, 0.08);
  color: var(--text-primary);
}

@media (max-width: 767px), (pointer: coarse) {
  .appearance-setting {
    min-height: 48px;
    padding: 6px 12px;
  }

  .appearance-setting-label {
    gap: 14px;
    font-size: 16px;
  }

  .appearance-setting-icon {
    width: 22px;
    height: 22px;
  }

  .appearance-setting-option {
    min-height: 36px;
    padding: 0 12px;
    font-size: 14px;
  }
}
</style>
