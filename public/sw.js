// Reported to the server on each page load, so a device still running an
// older worker can be told apart from one that never receives pushes.
const SW_VERSION = 'receipts-3'
const NOTIFICATION_ICON = '/icons/app-192.png'
/** Android draws the badge from its alpha alone: a white mark on transparency. */
const NOTIFICATION_BADGE = '/icons/badge-96.png'

self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim())
})

self.addEventListener('message', (event) => {
  if (event.data?.type === 'codexui-sw-version') event.ports[0]?.postMessage({ version: SW_VERSION })
})

self.addEventListener('push', (event) => {
  event.waitUntil(showPushNotification(event))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil(openNotificationDestination(event.notification.data?.url))
})

async function showPushNotification(event) {
  let payload = {}
  try {
    payload = event.data?.json() ?? {}
  } catch {
    payload = {
      title: 'Agents',
      body: event.data?.text() || 'Codex finished responding',
    }
  }

  if (payload.mode === 'unfocused') {
    const openClients = await self.clients.matchAll({
      type: 'window',
      includeUncontrolled: true,
    })
    if (openClients.some((client) => client.focused === true)) {
      await reportReceipt(payload.tag, false, '')
      return
    }
  }

  try {
    await self.registration.showNotification(payload.title || 'Agents', {
      body: payload.body || 'Codex finished responding',
      tag: payload.tag || undefined,
      // A same-tag alert (every Send test, a repeated sign-in alert) replaces the
      // previous one silently in Chrome unless asked to alert again.
      renotify: Boolean(payload.tag),
      icon: payload.icon || NOTIFICATION_ICON,
      badge: payload.badge || NOTIFICATION_BADGE,
      data: {
        url: normalizeDestination(payload.url),
      },
    })
  } catch (error) {
    await reportReceipt(payload.tag, false, String(error))
    throw error
  }
  await reportReceipt(payload.tag, true, '')
}

// Tell the server this device got the push and whether it showed it. A lost
// alert is then either undelivered (no receipt) or hidden by the OS (shown).
async function reportReceipt(tag, shown, error) {
  try {
    const subscription = await self.registration.pushManager.getSubscription()
    if (!subscription) return
    const receipt = {
      endpoint: subscription.endpoint,
      tag: tag || '',
      shown,
      permission: self.Notification?.permission || '',
      error,
    }
    // Open pages forward it too: a gateway such as Cloudflare Access may let
    // page requests through but not the worker's.
    const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    for (const page of pages) page.postMessage({ type: 'codexui-push-receipt', receipt })
    await fetch('/codex-api/push/receipt', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...receipt, via: 'worker' }),
    })
  } catch {
    // A receipt is diagnostic only; never let it block the notification.
  }
}

async function openNotificationDestination(rawDestination) {
  const destination = normalizeDestination(rawDestination)
  const destinationUrl = new URL(destination, self.location.origin)
  const openClients = await self.clients.matchAll({
    type: 'window',
    includeUncontrolled: true,
  })

  const matchingClient = openClients.find((client) => {
    try {
      return new URL(client.url).origin === destinationUrl.origin
    } catch {
      return false
    }
  })

  if (matchingClient) {
    await matchingClient.focus()
    if ('navigate' in matchingClient) {
      await matchingClient.navigate(destinationUrl.href)
    }
    return
  }

  if (self.clients.openWindow) {
    await self.clients.openWindow(destinationUrl.href)
  }
}

function normalizeDestination(value) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    return '/#/'
  }

  try {
    const destination = new URL(value, self.location.origin)
    if (destination.origin !== self.location.origin) {
      return '/#/'
    }
    return `${destination.pathname}${destination.search}${destination.hash}`
  } catch {
    return '/#/'
  }
}
