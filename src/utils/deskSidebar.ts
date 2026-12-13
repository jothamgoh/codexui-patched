/**
 * Small decisions behind the desktop sidebar, kept free of Vue so the tests load this file.
 */

/** Claude names a personal account's organization after its email: "jo@example.com's Organization". */
const PERSONAL_ORGANIZATION = /@|['’]s organi[sz]ation$/iu

/**
 * The footer's account line, as Claude Duet's sidebar ends ("Jotham · Thewiseotter"): who is signed
 * in, then their organization when it has a name of its own. Both '' while no one is.
 */
export function accountLine(account: { email?: string | null; organization?: string | null }): { name: string; organization: string } {
  const name = account.email?.trim() ?? ''
  const organization = account.organization?.trim() ?? ''
  return { name, organization: organization && !PERSONAL_ORGANIZATION.test(organization) ? organization : '' }
}
