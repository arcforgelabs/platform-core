// The claw list. The private platform deploy writes it to the CLAWS KV
// namespace (key "claws") from customers/*.yaml. It holds no secrets.
export type ClawRecord = {
  // The box ID (customers/README.md, version 2).
  name: string
  // The account (client) ID of an Arc Forge sign-in box. Such a record has
  // no emails: its user list is in Keycloak (routes/boxes.ts).
  account?: string
  label: string
  hostname: string
  emails?: string[]
  email_domains?: string[]
  groups?: string[]
  status?: string
  version?: string
}

export type Claw = {
  archive?:
    | 'available'
    | 'archiving'
    | 'archived'
    | 'unarchiving'
    | 'archive-blocked'
    | 'archive-cancelling'
    | 'archive-cancel-blocked'
    | 'restore-blocked'
  appearance?: {
    style: 'lobster' | 'pixel'
    palette: string
    mascot?: string | null
  }
  name: string
  label: string
  url: string
  connection?: 'connected' | 'unknown' | 'stale'
  nameUpdate?: { target: string; state: 'pending' | 'failed' }
  // The box's account, for a ticket about it; none for a legacy box.
  account?: string
  status?: string
  // The status strip: the last checks, oldest first (box-status.ts).
  checks?: { at: string; state: 'ok' | 'unknown' | 'down' }[]
  version?: string
}

const hostnamePattern = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/

export function parseClaws(
  raw: string | null,
  strictAccount?: string
): ClawRecord[] {
  if (!raw) return []
  const value: unknown = JSON.parse(raw)
  if (!Array.isArray(value)) throw new Error('claws must be a JSON array')
  return value.filter((c): c is ClawRecord => {
    const valid =
      typeof c === 'object' &&
      c !== null &&
      typeof c.name === 'string' &&
      typeof c.hostname === 'string' &&
      hostnamePattern.test(c.hostname)
    // Inventory must distinguish a damaged account record from no computers.
    if (!valid && strictAccount && c?.account === strictAccount)
      throw new Error('invalid account inventory')
    return valid
  })
}

// A person sees a claw when their email is listed, or their email domain is.
// The boxes in `on` (Arc Forge sign-in boxes they are on) are added.
export function clawsFor(
  email: string,
  records: ClawRecord[],
  on: ClawRecord[] = []
): Claw[] {
  const address = email.trim().toLowerCase()
  const at = address.lastIndexOf('@')
  if (at < 1) return []
  const domain = address.slice(at + 1)

  return records
    .filter(
      (c) =>
        !c.account &&
        ((c.emails ?? []).some((e) => e.toLowerCase() === address) ||
          (c.email_domains ?? []).some((d) => d.toLowerCase() === domain))
    )
    .concat(on)
    .map((c) => ({
      name: c.name,
      label: c.label || c.name,
      url: `https://${c.hostname}/`,
      ...(c.account ? { account: c.account } : {}),
      status: c.status,
      version: c.version,
    }))
    .sort((a, b) => a.label.localeCompare(b.label))
}
