import { createRouter, createWebHashHistory } from 'vue-router'
import { readCurrentChannelId } from '../composables/useChannels'
import { EVERYTHING_CHANNEL_ID } from '../types/channels'
import { landingRoute } from '../utils/appRoutes'

const EmptyRouteView = {
  render: () => null,
}

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    // `/#/` lands on the channel Jo was last in, keeping what its query asks for (see landingRoute).
    {
      path: '/',
      name: 'home',
      redirect: (to) => landingRoute(to.query, readCurrentChannelId()),
    },
    {
      path: '/channel/:channelId',
      name: 'channel',
      component: EmptyRouteView,
    },
    {
      path: '/tasks',
      name: 'tasks',
      component: EmptyRouteView,
    },
    {
      path: '/chats',
      name: 'chats',
      component: EmptyRouteView,
    },
    {
      path: '/task/:todoId',
      name: 'task',
      component: EmptyRouteView,
    },
    {
      path: '/new',
      name: 'new-chat',
      component: EmptyRouteView,
    },
    {
      path: '/thread/:threadId',
      name: 'thread',
      component: EmptyRouteView,
    },
    {
      path: '/skills',
      name: 'skills',
      component: EmptyRouteView,
    },
    // The old Scheduled tasks screen: its jobs are tasks that repeat now, in Everything's Tasks.
    {
      path: '/scheduled',
      redirect: { name: 'tasks', query: { channel: EVERYTHING_CHANNEL_ID } },
    },
    {
      path: '/mcps',
      name: 'mcps',
      component: EmptyRouteView,
    },
    {
      path: '/plugins',
      name: 'plugins',
      component: EmptyRouteView,
    },
    {
      path: '/voice/:code',
      name: 'voice',
      component: EmptyRouteView,
    },
    // vue-router keeps the query through these redirects, so /new-thread?voice=<code> still prefills
    // (tests/voicePages.e2e.mjs checks it).
    {
      path: '/new-thread',
      redirect: { name: 'new-chat' },
    },
    { path: '/:pathMatch(.*)*', redirect: { name: 'home' } },
  ],
})

export default router
