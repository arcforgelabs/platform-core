import { useEffect } from 'react'
import { useMe } from '@/lib/api'

type ChatwootWindow = Window & {
  chatwootSettings?: Record<string, unknown>
  chatwootSDK?: { run: (o: { websiteToken: string; baseUrl: string }) => void }
  $chatwoot?: {
    setUser: (
      id: string,
      user: { name: string; identifier_hash: string }
    ) => void
  }
}

// The chat with Arc Forge support (Citadel step 6): Chatwoot's widget from
// the support desk. The Worker gives the settings only to a signed-in
// customer, with a hash of their ID; Chatwoot takes the ID only with it.
// Besides, only a name (the widget needs one), never the email: Chatwoot
// merges contacts by email, and anyone can put an email on their own
// anonymous contact. The desk's staff page trusts only a verified ID.
export function SupportChat() {
  const me = useMe()
  const chat = me.data?.supportChat
  const name = me.data?.name || 'Console customer'
  useEffect(() => {
    if (!chat || document.getElementById('support-chat-sdk')) return
    const w = window as ChatwootWindow
    w.chatwootSettings = {
      position: 'right',
      launcherTitle: 'Arc Forge support',
      darkMode: 'auto',
      type: 'expanded_bubble',
    }
    const ready = () =>
      w.$chatwoot?.setUser(chat.identifier, {
        name,
        identifier_hash: chat.identifierHash,
      })
    window.addEventListener('chatwoot:ready', ready, { once: true })
    const script = document.createElement('script')
    script.id = 'support-chat-sdk'
    script.src = `${chat.url}/packs/js/sdk.js`
    script.async = true
    script.onload = () =>
      w.chatwootSDK?.run({ websiteToken: chat.websiteToken, baseUrl: chat.url })
    document.body.appendChild(script)
  }, [chat, name])
  return null
}
