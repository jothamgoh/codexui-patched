import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import { createCodexBridgeMiddleware } from "./src/server/codexAppServerBridge";
import { createWebPushTurnNotifier } from "./src/server/webPushTurnNotifier";
import { createTelegramTurnNotifier } from "./src/server/telegramTurnNotifier";
import { createTurnNotificationRouter } from "./src/server/turnNotificationRouter";
import { createServerNotificationScheduler } from "./src/server/notificationScheduler";
import { createServerVoiceHandler } from "./src/server/voice/voiceRoutes";
import { createServerWatchHandler } from "./src/server/watch/watchRoutes";
import { allowedHostsFromEnv, createRequestGuard, isLoopbackAddress } from "./src/server/requestGuard";
import { loadCodexUiEnv } from "./src/server/envFile";
import { createLocalImageRoute } from "./src/server/madeRoutes";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath, URL } from "node:url";

loadCodexUiEnv({ appRootDir: process.cwd() });

function getWorktreeName(): string {
  const normalizedCwd = process.cwd().replace(/\\/g, "/");
  const segments = normalizedCwd.split("/").filter(Boolean);
  const worktreesIndex = segments.lastIndexOf("worktrees");
  if (worktreesIndex >= 0 && worktreesIndex + 1 < segments.length) {
    return segments[worktreesIndex + 1];
  }
  return segments[segments.length - 1] ?? "unknown";
}

const worktreeName = getWorktreeName();

export default defineConfig({
  define: {
    "import.meta.env.VITE_WORKTREE_NAME": JSON.stringify(worktreeName),
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  server: {
    // The dev server mounts the bridge with no password: anyone who reaches it can run commands.
    host: "127.0.0.1",
    port: 5173,
    watch: {
      ignored: [
        '**/.omx/**',
        '**/.cursor/**',
        '**/.playwright-cli/**',
        '**/dist/**',
        '**/dist-cli/**',
      ],
    },
  },
  plugins: [
    vue(),
    tailwindcss(),
    {
      name: "codex-bridge",
      configureServer(server) {
        const host = server.config.server.host;
        const loopbackOnly = host === undefined || (typeof host === "string" && isLoopbackAddress(host));
        if (!loopbackOnly) {
          console.warn("\n[guard] This dev server listens on your network with no password: anyone who reaches it can run commands on this computer.\n");
        }
        // First, so nothing below answers another site's page or a name pointed at this computer.
        server.middlewares.use(createRequestGuard({ allowedHosts: allowedHostsFromEnv(), loopbackOnly }).middleware);
        const bridge = createCodexBridgeMiddleware();
        const webPushTurnNotifier = createWebPushTurnNotifier();
        const telegramTurnNotifier = createTelegramTurnNotifier();
        const notificationScheduler = createServerNotificationScheduler({ bridge, webPush: webPushTurnNotifier, telegram: telegramTurnNotifier });
        const turnNotificationRouter = createTurnNotificationRouter({
          bridge,
          telegramTurnNotifier,
          webPushTurnNotifier,
          quietHours: notificationScheduler,
        });
        server.middlewares.use(createLocalImageRoute());
        server.middlewares.use(telegramTurnNotifier.handleRequest);
        server.middlewares.use(notificationScheduler.handleRequest);
        server.middlewares.use(webPushTurnNotifier.handleRequest);
        // Before the voice routes, which claim the whole shortcut prefix.
        server.middlewares.use(createServerWatchHandler(bridge.watch, webPushTurnNotifier));
        const voiceHandler = createServerVoiceHandler(bridge.voice, webPushTurnNotifier);
        server.middlewares.use(voiceHandler);
        server.middlewares.use(bridge);
        server.httpServer?.once("close", () => {
          voiceHandler.dispose();
          notificationScheduler.dispose();
          turnNotificationRouter.dispose();
          bridge.dispose();
        });
      },
    },
  ],
});
