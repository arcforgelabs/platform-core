export const states = {
  updating: { label: 'Updating', state: 'updating' },
  disabled: { label: 'Paired', state: 'off' },
  paused: { label: 'Remote disconnected', state: 'paused' },
  unavailable: { label: 'Remote unavailable', state: 'down' },
  ready: { label: 'Ready', state: 'ok' },
} as const
export const archiveLabel = {
  archiving: 'Archiving',
  archived: 'Archived',
  unarchiving: 'Unarchiving',
  'archive-blocked': 'Archive interrupted',
  'archive-cancelling': 'Cancelling archive',
  'archive-cancel-blocked': 'Archive cancellation interrupted',
  'restore-blocked': 'Unarchive interrupted',
} as const

export function localErrorDetails(lastSeen: number | null) {
  // Only include known diagnostic fields. The gateway record can contain keys.
  return [
    'Arc Forge Console — Local agent — Remote unavailable',
    'Remote access is on, but the Console can’t reach this agent. Check that its computer is online and OpenClaw is running.',
    lastSeen == null
      ? 'No check-in recorded.'
      : 'Last check-in (UTC) ' + new Date(lastSeen).toISOString(),
  ].join('\n')
}
