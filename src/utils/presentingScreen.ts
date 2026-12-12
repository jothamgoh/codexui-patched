/**
 * The screen a phone page sheet covers recedes behind it, as iOS does: a little smaller, with
 * rounded corners and a dim over it. `amount` runs from 0 (as it was) to 1 (fully behind an open
 * sheet); a drag on the sheet brings it back as the sheet goes down.
 */
const RECEDED_SCALE = 0.94
const RECEDED_RADIUS_PX = 14

/** The transform and corners for a screen `amount` of the way behind a sheet. */
export function recededStyle(amount: number): { transform: string; borderRadius: string } {
  const share = Math.min(1, Math.max(0, amount))
  if (share === 0) return { transform: '', borderRadius: '' }
  const scale = 1 - (1 - RECEDED_SCALE) * share
  return { transform: `scale(${scale.toFixed(4)})`, borderRadius: `${(RECEDED_RADIUS_PX * share).toFixed(1)}px` }
}

/** Moves `screen` `amount` of the way behind a sheet, taking `transition` ('none' to follow a finger). */
export function recedeScreen(screen: HTMLElement | null, amount: number, transition = 'none'): void {
  if (!screen) return
  const { transform, borderRadius } = recededStyle(amount)
  screen.style.transformOrigin = '50% 0%'
  screen.style.transition = transition === 'none' ? 'none' : `transform ${transition}, border-radius ${transition}`
  screen.style.transform = transform
  screen.style.borderRadius = borderRadius
  if (amount <= 0 && transition === 'none') screen.style.transition = ''
}

/** The app's screen, behind any page sheet. */
export function appScreen(): HTMLElement | null {
  return typeof document === 'undefined' ? null : document.querySelector<HTMLElement>('.desktop-layout')
}
