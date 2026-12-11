import { computed, ref, watch } from 'vue'
import {
  nextThemePreference,
  parseThemePreference,
  resolveTheme,
  type ResolvedTheme,
  type ThemePreference,
} from '../utils/themePreference'

export type { ThemePreference } from '../utils/themePreference'

const THEME_STORAGE_KEY = 'codex-web-local.theme.v1'
// The page background of each theme in style.css, so the browser chrome matches it.
const THEME_COLORS: Record<ResolvedTheme, string> = {
  light: '#faf9f5',
  dark: '#0b0b0b',
}
const DARK_QUERY = '(prefers-color-scheme: dark)'

function loadThemePreference(): ThemePreference {
  if (typeof window === 'undefined') return 'system'
  return parseThemePreference(window.localStorage.getItem(THEME_STORAGE_KEY))
}

function systemPrefersDark(): boolean {
  return typeof window !== 'undefined' && window.matchMedia(DARK_QUERY).matches
}

function applyTheme(theme: ResolvedTheme): void {
  if (typeof document === 'undefined') return
  document.documentElement.dataset.theme = theme
  document.documentElement.style.colorScheme = theme
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLORS[theme])
}

/** Shared by every caller: the stored choice, and what the device prefers right now. */
const preference = ref<ThemePreference>(loadThemePreference())
const prefersDark = ref(systemPrefersDark())
const theme = computed<ResolvedTheme>(() => resolveTheme(preference.value, prefersDark.value))
let following = false

/** Applies the theme before the app mounts, and follows the device while the choice is System. */
export function initializeTheme(): void {
  applyTheme(theme.value)
  if (following || typeof window === 'undefined') return
  following = true
  window.matchMedia(DARK_QUERY).addEventListener('change', (event) => { prefersDark.value = event.matches })
  watch(theme, applyTheme)
  watch(preference, (value) => window.localStorage.setItem(THEME_STORAGE_KEY, value))
}

export function useTheme() {
  initializeTheme()
  const isDarkTheme = computed(() => theme.value === 'dark')

  function setThemePreference(value: ThemePreference): void {
    preference.value = value
  }

  function cycleThemePreference(): void {
    preference.value = nextThemePreference(preference.value)
  }

  return {
    theme,
    themePreference: computed(() => preference.value),
    isDarkTheme,
    setThemePreference,
    cycleThemePreference,
  }
}
