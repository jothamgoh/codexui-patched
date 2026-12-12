import { inject, onScopeDispose, watch } from 'vue'
import { routerKey } from 'vue-router'

/**
 * A sheet belongs to the screen it opened on. When the app leaves that screen (a push notification
 * opening a chat, going back, a link followed outside the sheet), the sheet closes as if dismissed,
 * so it never covers the screen that comes next. Staying on the screen keeps it open, however the
 * address's query changes (`?todo=` or `?card=` read and cleared). The screen is the route's path
 * at the moment the sheet opens, so a sheet opened for the screen a link lands on stays open there.
 *
 * The check runs as a navigation guard, before the next screen is shown: the host closes the sheet
 * and redraws first (Vue's update runs ahead of the router's next step), so a sheet that the next
 * screen opens is a new one, and a host that leaves along with the screen still hears it close.
 */
export function useCloseOnLeave(isOpen: () => boolean, close: () => void): void {
  // Drawn without the app's router, as on a component's test page, there is no screen to leave.
  const router = inject(routerKey, null)
  if (!router) return
  let removeGuard: (() => void) | null = null
  function forget(): void {
    removeGuard?.()
    removeGuard = null
  }
  watch(isOpen, (open) => {
    forget()
    if (!open) return
    const screen = router.currentRoute.value.path
    removeGuard = router.beforeResolve((to) => {
      if (to.path !== screen) close()
    })
  }, { immediate: true, flush: 'sync' })
  onScopeDispose(forget)
}
