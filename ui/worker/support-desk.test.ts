import { describe, expect, it } from 'vitest'
import {
  deskOrigin,
  framedByDesk,
  hmac,
  supportChat,
  withDesk,
} from './support-desk'

const UID = '154503e8-c46d-48e2-80f3-a6e05ee4278b'
const on = {
  CHATWOOT_URL: 'https://support.arcforge.au',
  CHATWOOT_WEBSITE_TOKEN: 'Hm6bkWekS5UQqSgMVVcUdjxW',
  CHATWOOT_IDENTITY_KEY: 'test-identity-key',
}

describe('support desk', () => {
  it('makes the hash Chatwoot checks: HMAC-SHA256 of the ID, in hex', async () => {
    // RFC 4231 test case 2.
    expect(await hmac('Jefe', 'what do ya want for nothing?')).toBe(
      '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843'
    )
  })

  it('gives the widget the ID and its hash only when every value is set', async () => {
    expect(await supportChat(on, UID)).toEqual({
      url: 'https://support.arcforge.au',
      websiteToken: 'Hm6bkWekS5UQqSgMVVcUdjxW',
      identifier: UID,
      identifierHash: await hmac('test-identity-key', UID),
    })
    expect(await supportChat({ ...on, CHATWOOT_IDENTITY_KEY: '' }, UID)).toBe(
      null
    )
    expect(
      await supportChat({ ...on, CHATWOOT_WEBSITE_TOKEN: 'a b' }, UID)
    ).toBe(null)
    expect(await supportChat({ ...on, CHATWOOT_URL: undefined }, UID)).toBe(
      null
    )
    expect(await supportChat(on, '')).toBe(null)
  })

  it('takes only an https origin as the desk', () => {
    expect(deskOrigin(on)).toBe('https://support.arcforge.au')
    for (const bad of [
      'http://support.arcforge.au',
      'https://support.arcforge.au/',
      'https://support.arcforge.au/app',
      'https://*.arcforge.au',
      'support.arcforge.au',
      'https://support.arcforge.au:8443',
      "https://support.arcforge.au 'unsafe-inline'",
      '',
    ])
      expect(deskOrigin({ CHATWOOT_URL: bad })).toBe(null)
  })

  it("adds only the desk's script and frame to the page policy", () => {
    const csp =
      "default-src 'self'; script-src 'self' https://js.stripe.com; frame-src https://js.stripe.com; connect-src 'self'; frame-ancestors 'none'"
    expect(withDesk(csp, null)).toBe(csp)
    expect(withDesk(csp, 'https://support.arcforge.au')).toBe(
      "default-src 'self'; script-src 'self' https://support.arcforge.au/packs/js/sdk.js https://js.stripe.com; frame-src https://support.arcforge.au https://js.stripe.com; connect-src 'self'; frame-ancestors 'none'"
    )
    expect(framedByDesk(csp, 'https://support.arcforge.au')).toContain(
      'frame-ancestors https://support.arcforge.au'
    )
  })
})
