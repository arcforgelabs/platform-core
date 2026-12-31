// Presentation adapter for the pinned Control UI. Preserve native labels for
// assistive technology. Never edit the transcript, reply actions or permissions.
function initials(name) {
  return name.trim().split(/\s+/).slice(0,2).map(w => Array.from(w)[0]?.toUpperCase()).join('')
}
function decorate(host) {
  const selector = '[id^="chat-panel-"][id$="-conversation"]'
  const active = new Map()
  function render(root, data) {
    const labels = new Map(data.people.filter(p => p.kind !== 'agent').map(p =>
      [(p.kind === 'staff' ? 'Arc Forge · ' : 'Customer · ') + p.name, p]))
    for (const el of root.querySelectorAll('.chat-group.user .chat-group-footer .chat-sender-name, .chat-avatar--sender-initials, .chat-reply-attribution__target .chat-author-avatar, .chat-reply-attribution__target .chat-reply-attribution__name')) {
      const avatar = el.getAttribute('role') === 'img'
      const label = avatar ? el.getAttribute('aria-label') : el.textContent.trim()
      const person = labels.get(label)
      if (!person) {
        if (el.hasAttribute('data-af-role')) clear(el)
        continue
      }
      const {kind,name,photo} = person
      el.dataset.afRole = kind
      el.dataset.afLabel = avatar ? initials(name) : name
      if (avatar && photo) el.style.setProperty('--af-photo', 'url("' + photo + '")')
      else el.style.removeProperty('--af-photo')
    }
  }
  function clear(el) {
    delete el.dataset.afRole
    delete el.dataset.afLabel
    el.style.removeProperty('--af-photo')
  }
  function retire(root) {
    active.delete(root)
    root.querySelectorAll('[data-af-role]').forEach(clear)
  }
  async function refresh(root, state) {
    if (state.loading) return
    state.loading = true
    try {
      const data = await host.request('arcforgelabs-chatwoot.details', {sessionKey:state.key})
      if (active.get(root) !== state || root.id !== state.id) return
      state.data = data
      render(root, data)
    } catch {
      if (active.get(root) === state) {
        state.data = null
        root.querySelectorAll('[data-af-role]').forEach(clear)
      }
    } finally { state.loading = false }
  }
  function scan() {
    for (const [root, state] of active)
      if (!root.isConnected || root.id !== state.id) retire(root)
    for (const root of document.querySelectorAll(selector)) {
      const state = active.get(root)
      if (state) {
        if (state.data) render(root,state.data)
        continue
      }
      let key
      try { key = JSON.parse(decodeURIComponent(root.id.slice(11,-13)))[1] } catch { continue }
      if (!/^agent:support-lab:dashboard:[a-f0-9-]{36}$/.test(key)) continue
      const entry = {key,id:root.id}
      active.set(root,entry)
      refresh(root,entry)
    }
  }
  const observer = new MutationObserver(scan)
  observer.observe(document.body,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['id','aria-label']})
  scan()
  const timer = setInterval(()=>active.forEach((state,root)=>refresh(root,state)),15000)
  return () => {
    clearInterval(timer)
    observer.disconnect()
    for (const root of active.keys()) retire(root)
  }
}
export default {
  id: 'arcforgelabs-chatwoot',
  activate(host) {
    host.ui.registerPanel({
      id: 'support',
      label: 'Support details',
      icon: 'bookOpenText',
      mount(container, context) {
        const box = document.createElement('section')
        box.style.cssText = 'padding:18px;overflow-wrap:anywhere;line-height:1.6'
        container.replaceChildren(box)
        let revision = 0
        function line(tag, text, style = '') {
          const el = document.createElement(tag)
          el.textContent = text
          el.style.cssText = style
          box.append(el)
        }
        let active
        async function refresh(ctx) {
          const { sessionKey, agentId } = ctx.props
          const current = ++revision
          const stale = () => current !== revision || ctx.signal.aborted
          if (active !== sessionKey) box.textContent = 'Reading support details…'
          active = sessionKey
          try {
            if (agentId !== 'support-lab') throw Error()
            const data = await ctx.host.request('arcforgelabs-chatwoot.details', {sessionKey})
            if (stale()) return
            box.replaceChildren()
            line('strong', 'Chatwoot #' + data.conversation, 'font-size:16px')
            line('div', 'People', 'opacity:.7;margin:18px 0 4px')
            for (const {kind,name,photo} of data.people) {
              const row = document.createElement('div')
              row.style.cssText = 'display:flex;justify-content:space-between;gap:12px;padding:6px 0'
              const face = document.createElement('span')
              face.className = 'af-support-face'
              face.dataset.afRole = kind
              face.textContent = initials(name)
              if (photo) face.style.backgroundImage = 'url("' + photo + '")'
              if (photo) face.style.color = 'transparent'
              row.append(face, name)
              const role = document.createElement('strong')
              role.style.cssText = 'margin-left:auto;font-size:12px;white-space:nowrap'
              role.textContent = {customer:'Customer',staff:'Arc Forge',agent:'AI'}[kind]
              row.append(role)
              box.append(row)
            }
            line('div', 'Private drafts only', 'margin-top:16px;font-weight:600')
            line('div', 'Customer turns · ' + data.turns, 'opacity:.75')
          } catch {
            if (!stale()) box.textContent = 'No verified support details available.'
          }
        }
        let ctx = context
        refresh(ctx)
        const timer = setInterval(() => { if (ctx.presented !== false) refresh(ctx) }, 15000)
        return {
          update(next) {
            ctx = next
            if (next.props.sessionKey !== active) refresh(next)
          },
          dispose() { revision++; clearInterval(timer); box.remove() }
        }
      },
    })
    return decorate(host)
  },
}
