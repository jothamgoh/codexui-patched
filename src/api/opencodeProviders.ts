import type { OpenCodeIntegration } from '../utils/opencodeIntegrations'
import { request } from './providerAccounts'

/** Connecting model providers to OpenCode: API keys, browser sign-ins, and switching between them. */

export type OpenCodeSignIn = {
  attemptID: string
  url: string
  instructions: string
  /** 'auto' finishes by itself; 'code' wants a code or the address the provider ends on pasted back. */
  mode: 'auto' | 'code'
  paste?: true
  notice?: string
}

export type OpenCodeSignInStatus = { status: 'pending' | 'complete' | 'failed' | (string & {}); message?: string }

const BASE = '/codex-api/providers/opencode'

function post<T>(path: string, body: unknown = {}): Promise<T> {
  return request<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
}

const part = encodeURIComponent

export function getOpenCodeIntegrations(): Promise<OpenCodeIntegration[]> {
  return request(`${BASE}/integrations`)
}

export function saveOpenCodeKey(integrationId: string, key: string, label?: string): Promise<OpenCodeIntegration> {
  return post(`${BASE}/integrations/${part(integrationId)}/key`, label ? { key, label } : { key })
}

export function startOpenCodeSignIn(integrationId: string, methodID: string, answer?: Record<string, unknown>): Promise<OpenCodeSignIn> {
  return post(`${BASE}/integrations/${part(integrationId)}/oauth`, answer ? { methodID, answer } : { methodID })
}

export function getOpenCodeSignIn(integrationId: string, attemptID: string): Promise<OpenCodeSignInStatus> {
  return request(`${BASE}/integrations/${part(integrationId)}/oauth/${part(attemptID)}`)
}

export function finishOpenCodeSignIn(integrationId: string, attemptID: string, code: string): Promise<Record<string, never>> {
  return post(`${BASE}/integrations/${part(integrationId)}/oauth/${part(attemptID)}/complete`, { code })
}

export function cancelOpenCodeSignIn(integrationId: string, attemptID: string): Promise<unknown> {
  return request(`${BASE}/integrations/${part(integrationId)}/oauth/${part(attemptID)}`, { method: 'DELETE' })
}

export function removeOpenCodeConnection(credentialID: string): Promise<unknown> {
  return post(`${BASE}/credentials/${part(credentialID)}/remove`)
}

export function activateOpenCodeConnection(credentialID: string): Promise<unknown> {
  return post(`${BASE}/credentials/${part(credentialID)}/activate`)
}
