// Only sender metadata from this bound transcript crosses the UI boundary.
export function supportDetails(row, history) {
  if (!row || row.session_key !== history?.sessionKey ||
      row.session_id !== history.sessionId || history.hasMore ||
      !Number.isSafeInteger(row.conversation) || row.conversation < 1)
    throw Error('Unverified session')
  const people = new Map()
  for (const message of history.messages) {
    if (message.role !== 'user') continue
    const { senderId: id, senderName: label } = message.__openclaw ?? {}
    const customer = id === 'chatwoot:customer:' + row.thread
    if (!customer && !/^chatwoot:[1-9]\d*$/.test(id)) continue
    const prefix = customer ? 'Customer · ' : 'Arc Forge · '
    if (typeof label !== 'string' || !label.startsWith(prefix)) continue
    const name = label.slice(prefix.length).trim()
    if (!name || name.length > 128 || /[\p{Cc}\p{Cf}]/u.test(name)) continue
    people.set(id, { kind: customer ? 'customer' : 'staff', name })
  }
  if (!people.has('chatwoot:customer:' + row.thread)) throw Error('No verified customer')
  if (/^iVBORw0KGgo[A-Za-z0-9+/]{1,43681}={0,2}$/.test(row.png))
    people.get('chatwoot:customer:' + row.thread).photo = 'data:image/png;base64,' + row.png
  return {
    conversation: row.conversation,
    people: [...people.values(), { kind: 'agent', name: 'Support Lab' }],
    privateOnly: true,
    turns: history.messages.filter(m => m.role === "user" && m.__openclaw?.senderId === "chatwoot:customer:" + row.thread).length,
  }
}
