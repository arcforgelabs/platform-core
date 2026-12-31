import { renderRoute } from '@/test/render-route'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { identifierFrom } from '@/lib/support-desk'

const DESK = 'https://support.example'
const UID = '33333333-3333-4333-8333-333333333333'
const context = (
  contact: Record<string, unknown>,
  meta: Record<string, unknown> = { hmac_verified: true }
) =>
  JSON.stringify({
    event: 'appContext',
    data: { contact, conversation: { meta } },
  })
const from = (origin: string, data: unknown) =>
  identifierFrom(DESK, new MessageEvent('message', { origin, data }))

afterEach(() => {
  vi.unstubAllGlobals()
  document.getElementById('support-chat-sdk')?.remove()
  const w = window as unknown as Record<string, unknown>
  delete w.chatwootSDK
  delete w.$chatwoot
})

describe('support desk panel', () => {
  it('issues a support code for the email thread shown by Chatwoot', async () => {
    const s = await renderRoute('/desk-panel', {
      me: {
        email: 'sam@arcforge.example',
        name: 'sam',
        accountsUrl: null,
        staff: true,
        staffRole: 'support',
        supportDesk: DESK,
        supportClaims: true,
      },
    })
    await expect.element(s.getByText('Waiting for the ticket…')).toBeVisible()
    const fetcher = vi.fn(async () =>
      Response.json({ code: 'a'.repeat(32), channel: 'email' })
    )
    vi.stubGlobal('fetch', fetcher)
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: DESK,
        source: window.parent,
        data: JSON.stringify({
          event: 'appContext',
          data: {
            conversation: {
              id: 113,
              inbox_id: 7,
              meta: { channel: 'Channel::Email' },
            },
          },
        }),
      })
    )
    await s.getByRole('button', { name: 'Generate support code' }).click()
    await expect
      .element(s.getByLabelText('Reply in this conversation with this message'))
      .toHaveValue(expect.stringContaining('a'.repeat(32)))
    expect(fetcher).toHaveBeenCalledWith(
      '/api/staff/tickets/issue-claim',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ inboxId: 7, conversationId: 113 }),
      })
    )
  })

  it("takes only the desk's ticket context, and only the contact's identifier", () => {
    expect(from(DESK, context({ identifier: UID }))).toBe(UID)
    // Name, email and attributes come from the customer's browser.
    expect(
      from(
        DESK,
        context({
          email: 'pat@quarry.example',
          custom_attributes: { account_id: 'cqrs00' },
        })
      )
    ).toBe(null)
    expect(from(DESK, context({ identifier: 'not-an-id' }))).toBe(null)
    // A contact can carry an identifier on a ticket Chatwoot did not
    // verify (an anonymous contact it merged by email).
    expect(from(DESK, context({ identifier: UID }, {}))).toBe(null)
    expect(
      from(DESK, context({ identifier: UID }, { hmac_verified: false }))
    ).toBe(null)
    expect(
      from(DESK, context({ identifier: UID }, { hmac_verified: 'true' }))
    ).toBe(null)
    expect(from('https://evil.example', context({ identifier: UID }))).toBe(
      undefined
    )
    expect(from(DESK, JSON.stringify({ event: 'other' }))).toBe(undefined)
    expect(from(DESK, 'not json')).toBe(undefined)
    expect(from(DESK, { event: 'appContext' })).toBe(undefined)
  })

  it('is for staff only', async () => {
    const s = await renderRoute('/desk-panel', {
      me: { email: 'pat@quarry.example', name: 'pat', accountsUrl: null },
    })
    await expect
      .element(s.getByText('This page is for Arc Forge staff.'))
      .toBeVisible()
  })

  it('waits for the ticket from the desk', async () => {
    const s = await renderRoute('/desk-panel', {
      me: {
        email: 'sam@arcforge.example',
        name: 'sam',
        accountsUrl: null,
        staff: true,
        staffRole: 'support',
        supportDesk: DESK,
      },
    })
    await expect.element(s.getByText('Waiting for the ticket…')).toBeVisible()
  })

  it('takes the ticket only from the frame that holds it', async () => {
    // The test page runs in a frame, as the panel does in the desk.
    expect(window.parent).not.toBe(window)
    const s = await renderRoute('/desk-panel', {
      me: {
        email: 'sam@arcforge.example',
        name: 'sam',
        accountsUrl: null,
        staff: true,
        staffRole: 'support',
        supportDesk: DESK,
      },
    })
    await expect.element(s.getByText('Waiting for the ticket…')).toBeVisible()
    const unverified = context({ identifier: UID }, { hmac_verified: false })
    // From another window (not the desk's frame): no change.
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: DESK,
        data: unverified,
        source: window,
      })
    )
    await new Promise((r) => setTimeout(r, 200))
    expect(
      s.getByText(/This ticket is not from a signed-in console person/).query()
    ).toBe(null)
    expect(s.getByText('Waiting for the ticket…').query()).not.toBe(null)
    window.dispatchEvent(
      new MessageEvent('message', {
        origin: DESK,
        data: unverified,
        source: window.parent,
      })
    )
    await expect
      .element(
        s.getByText(/This ticket is not from a signed-in console person/)
      )
      .toBeVisible()
  })
})

describe('support chat', () => {
  const customer = {
    email: 'pat@quarry.example',
    name: 'pat',
    accountsUrl: null,
    accounts: [{ id: 'cqrs00', name: 'Quarry', role: 'owner' }],
  }

  it("loads the desk's widget for a customer, with the ID, hash and a name only", async () => {
    const s = await renderRoute('/staff', {
      me: {
        ...customer,
        supportDesk: DESK,
        supportChat: {
          url: DESK,
          websiteToken: 'Hm6bkWekS5UQqSgMVVcUdjxW',
          identifier: UID,
          identifierHash: 'a'.repeat(64),
        },
      },
    })
    await expect
      .element(s.getByText('This page is for Arc Forge staff.'))
      .toBeVisible()
    const script = document.getElementById(
      'support-chat-sdk'
    ) as HTMLScriptElement | null
    expect(script?.src).toBe(`${DESK}/packs/js/sdk.js`)

    // The desk's script loads and the widget says it is ready.
    const run = vi.fn()
    const setUser = vi.fn()
    const w = window as unknown as Record<string, unknown>
    w.chatwootSDK = { run }
    w.$chatwoot = { setUser }
    expect(
      (window as unknown as { chatwootSettings: unknown }).chatwootSettings
    ).toMatchObject({
      launcherTitle: 'Arc Forge support',
      darkMode: 'auto',
      type: 'expanded_bubble',
    })
    script!.dispatchEvent(new Event('load'))
    expect(run).toHaveBeenCalledWith({
      websiteToken: 'Hm6bkWekS5UQqSgMVVcUdjxW',
      baseUrl: DESK,
    })
    window.dispatchEvent(new Event('chatwoot:ready'))
    // Never the email: Chatwoot merges contacts by email.
    expect(setUser).toHaveBeenCalledWith(UID, {
      name: 'pat',
      identifier_hash: 'a'.repeat(64),
    })
  })

  it('loads nothing when the desk gives no widget', async () => {
    const s = await renderRoute('/staff', {
      me: { ...customer, supportDesk: DESK, supportChat: null },
    })
    await expect
      .element(s.getByText('This page is for Arc Forge staff.'))
      .toBeVisible()
    expect(document.getElementById('support-chat-sdk')).toBe(null)
  })
})
