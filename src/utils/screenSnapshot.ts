/**
 * A still copy of a screen, shown behind a phone sheet that covers it: what an iOS sheet shows
 * of the screen it was presented over, while the app itself has moved on to the sheet's page.
 */
export type ScreenSnapshot = {
  node: HTMLElement
  /** Where its scrolled parts were, by their place among the copy's elements. */
  scrolled: Array<[index: number, top: number, left: number]>
}

function elementsOf(root: HTMLElement): HTMLElement[] {
  return [root, ...root.querySelectorAll<HTMLElement>('*')]
}

export function snapshotScreen(screen: HTMLElement): ScreenSnapshot {
  const scrolled: ScreenSnapshot['scrolled'] = []
  elementsOf(screen).forEach((element, index) => {
    if (element.scrollTop > 0 || element.scrollLeft > 0) scrolled.push([index, element.scrollTop, element.scrollLeft])
  })
  return { node: screen.cloneNode(true) as HTMLElement, scrolled }
}

/** Puts the copy in `container`, scrolled as the screen was. */
export function showSnapshot(container: HTMLElement, snapshot: ScreenSnapshot): void {
  container.replaceChildren(snapshot.node)
  const elements = elementsOf(snapshot.node)
  for (const [index, top, left] of snapshot.scrolled) {
    const element = elements[index]
    if (!element) continue
    element.scrollTop = top
    element.scrollLeft = left
  }
}
