import { fileURLToPath } from 'node:url'
import { dirname, extname, isAbsolute, join } from 'node:path'
import type { Server as HttpServer, IncomingMessage } from 'node:http'
import express, { type Express } from 'express'
import { createCodexBridgeMiddleware } from './codexAppServerBridge.js'
import { createAuthSession } from './authMiddleware.js'
import { createServerNotificationScheduler } from './notificationScheduler.js'
import { createTelegramTurnNotifier } from './telegramTurnNotifier.js'
import { createTurnNotificationRouter } from './turnNotificationRouter.js'
import { createWebPushTurnNotifier } from './webPushTurnNotifier.js'
import { createServerVoiceHandler } from './voice/voiceRoutes.js'
import { createServerWatchHandler } from './watch/watchRoutes.js'
import { createResponseCompression } from './responseCompression.js'
import { WebSocketServer, type WebSocket } from 'ws'

const __dirname = dirname(fileURLToPath(import.meta.url))
const distDir = join(__dirname, '..', 'dist')

export type ServerOptions = {
  password?: string
}

export type ServerInstance = {
  app: Express
  dispose: () => void
  attachWebSocket: (server: HttpServer) => void
}

const IMAGE_CONTENT_TYPES: Record<string, string> = {
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.gif': 'image/gif',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
}

function normalizeLocalImagePath(rawPath: string): string {
  const trimmed = rawPath.trim()
  if (!trimmed) return ''
  if (trimmed.startsWith('file://')) {
    try {
      return decodeURIComponent(trimmed.replace(/^file:\/\//u, ''))
    } catch {
      return trimmed.replace(/^file:\/\//u, '')
    }
  }
  return trimmed
}

export function createServer(options: ServerOptions = {}): ServerInstance {
  const app = express()
  const bridge = createCodexBridgeMiddleware()
  const telegramTurnNotifier = createTelegramTurnNotifier()
  const webPushTurnNotifier = createWebPushTurnNotifier()
  const notificationScheduler = createServerNotificationScheduler({ bridge, webPush: webPushTurnNotifier, telegram: telegramTurnNotifier })
  const turnNotificationRouter = createTurnNotificationRouter({
    bridge,
    telegramTurnNotifier,
    webPushTurnNotifier,
    quietHours: notificationScheduler,
  })
  const authSession = options.password ? createAuthSession(options.password) : null

  if (telegramTurnNotifier.statusMessage) {
    console.log(`[telegram] ${telegramTurnNotifier.statusMessage}`)
  }
  if (webPushTurnNotifier.statusMessage) {
    console.log(`[web-push] ${webPushTurnNotifier.statusMessage}`)
  }

  // 0. Gzip for clients that accept it (never the live event stream)
  app.use(createResponseCompression())

  // 1. Auth middleware (if password is set)
  if (authSession) {
    app.use(authSession.middleware)
  }

  // 2. Notification preferences: Telegram, the morning brief and quiet hours
  app.use(telegramTurnNotifier.handleRequest)
  app.use(notificationScheduler.handleRequest)

  // 3. Web Push subscription API
  app.use(webPushTurnNotifier.handleRequest)

  // 4. Watch API (/codex-api/voice/shortcut/watch/*), before the voice routes claim the shortcut prefix
  app.use(createServerWatchHandler(bridge.watch, webPushTurnNotifier))

  // 5. Voice commands (/codex-api/voice/*), before the bridge answers unknown routes with 404
  const voiceHandler = createServerVoiceHandler(bridge.voice, webPushTurnNotifier)
  app.use(voiceHandler)

  // 6. Bridge middleware for /codex-api/*
  app.use(bridge)

  // 7. Serve local images referenced in markdown (desktop parity for absolute image paths)
  app.get('/codex-local-image', (req, res) => {
    const rawPath = typeof req.query.path === 'string' ? req.query.path : ''
    const localPath = normalizeLocalImagePath(rawPath)
    if (!localPath || !isAbsolute(localPath)) {
      res.status(400).json({ error: 'Expected absolute local file path.' })
      return
    }

    const contentType = IMAGE_CONTENT_TYPES[extname(localPath).toLowerCase()]
    if (!contentType) {
      res.status(415).json({ error: 'Unsupported image type.' })
      return
    }

    res.type(contentType)
    res.setHeader('Cache-Control', 'private, max-age=300')
    res.sendFile(localPath, { dotfiles: 'allow' }, (error) => {
      if (!error) return
      if (!res.headersSent) res.status(404).json({ error: 'Image file not found.' })
    })
  })

  // 8. Static files from Vue build
  app.use(express.static(distDir))

  // 9. SPA fallback
  app.use((_req, res) => {
    res.sendFile(join(distDir, 'index.html'))
  })

  return {
    app,
    dispose: () => {
      voiceHandler.dispose()
      notificationScheduler.dispose()
      turnNotificationRouter.dispose()
      bridge.dispose()
    },
    attachWebSocket: (server: HttpServer) => {
      const wss = new WebSocketServer({ noServer: true })

      server.on('upgrade', (req: IncomingMessage, socket, head) => {
        const url = new URL(req.url ?? '', 'http://localhost')
        if (url.pathname !== '/codex-api/ws') {
          return
        }

        if (authSession && !authSession.isRequestAuthorized(req)) {
          socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
          socket.destroy()
          return
        }

        wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
          wss.emit('connection', ws, req)
        })
      })

      wss.on('connection', (ws: WebSocket) => {
        ws.send(JSON.stringify({ method: 'ready', params: { ok: true }, atIso: new Date().toISOString() }))
        const unsubscribe = bridge.subscribeNotifications((notification) => {
          if (ws.readyState !== 1) return
          ws.send(JSON.stringify(notification))
        })

        ws.on('close', unsubscribe)
        ws.on('error', unsubscribe)
      })
    },
  }
}
