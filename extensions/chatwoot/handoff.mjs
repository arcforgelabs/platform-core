// All identities come from a fresh server-side Chatwoot read, never message text.
export function ownerRequest(note, resolveInboundMentionDecision) {
  if (!Number.isSafeInteger(note?.assignee) || note.assignee < 1 ||
      note.assignee !== note.staffId || note.private !== true ||
      note.senderType !== 'user' || note.direction !== 'outgoing' ||
      typeof note.text !== 'string' || note.text.length > 8000) return null
  const match = /^@Support Lab(?:[:,])?\s+([\s\S]+)$/i.exec(note.text.trim())
  const decision = resolveInboundMentionDecision({
    isGroup:true, requireMention:true, canDetectMention:true,
    wasMentioned:!!match, allowedImplicitMentionKinds:[], allowTextCommands:false,
  })
  if (!match || decision.shouldSkip || !decision.effectiveWasMentioned) return null
  return match[1].trim() || null
}
