import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { startIsolatedVite } from './helpers/isolatedEnv.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const output = `${root}/output/computer-use-approval`
await mkdir(output, { recursive: true })
await writeFile(`${output}/fixture.js`, `import {createApp,h,reactive} from 'vue';
import {createPinia} from 'pinia';
import {createRouter,createMemoryHistory} from 'vue-router';
import Conversation from '/src/components/content/ThreadConversation.vue';
import '/src/style.css';
const state=reactive({pending:[{id:901,method:'item/permissions/requestApproval',threadId:'claude-fixture',turnId:'turn-1',itemId:'tool-1',receivedAtIso:new Date().toISOString(),params:{threadId:'claude-fixture',turnId:'turn-1',itemId:'tool-1',title:'Allow Claude to control this Mac?',reason:'Claude requested a Computer Use action. Review the current task before allowing it.',permissionKind:'computerUse',availableDecisions:['accept','acceptForSession','decline']}}],replies:[]});
window.fixture=state;
const router=createRouter({history:createMemoryHistory(),routes:[{path:'/',component:{render:()=>null}}]});
createApp({setup(){const respond=(payload)=>{state.replies.push(payload);state.pending=[]};return()=>h('main',{style:'height:100dvh;display:flex;flex-direction:column'},[h(Conversation,{messages:[{id:'user',role:'user',text:'Open System Settings and check the display options.'}],pendingRequests:state.pending,activeThreadId:'claude-fixture',isLoading:false,scrollState:null,liveOverlay:null,onRespondServerRequest:respond})])}}).use(createPinia()).use(router).mount('#app');`)
await writeFile(`${output}/index.html`, '<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0"><div id="app"></div><script type="module" src="/output/computer-use-approval/fixture.js"></script></body></html>')

const vite = await startIsolatedVite()
const browser = await chromium.launch({ headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 850 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(String(error)))
  await page.goto(`${vite.url}/output/computer-use-approval/index.html`)
  // Every width shows Duet's card: the request's title and reason, Decline and Allow once, and
  // Allow for this chat under "More choices".
  await page.getByRole('heading', { name: 'Allow Claude to control this Mac?', exact: true }).waitFor()
  await page.getByText('Claude requested a Computer Use action. Review the current task before allowing it.', { exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Allow once', exact: true }).count(), 1)
  assert.equal(await page.getByRole('button', { name: 'Decline', exact: true }).count(), 1)
  await page.screenshot({ path: `${output}/desktop.png` })
  await page.getByRole('button', { name: 'More choices', exact: true }).click()
  await page.getByRole('menuitem', { name: /^Allow for this chat/ }).waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('menuitem', { name: /^Allow for this chat/ }).waitFor({ state: 'detached' })
  assert.deepEqual(await page.evaluate(() => fixture.replies), [], 'Closing More choices answers nothing')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('heading', { name: 'Allow Claude to control this Mac?', exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Allow once', exact: true }).count(), 1)
  assert.equal(await page.getByRole('button', { name: 'Decline', exact: true }).count(), 1)
  await page.screenshot({ path: `${output}/mobile.png` })
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  await page.getByRole('button', { name: 'More choices', exact: true }).click()
  await page.getByRole('menuitem', { name: /^Allow for this chat/ }).click()
  assert.deepEqual(await page.evaluate(() => fixture.replies), [{ id: 901, result: { decision: 'acceptForSession' } }])
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ approvalCard: true, allowForChat: true, mobileOverflow: false }))
} finally {
  await browser.close()
  await vite.close()
}
