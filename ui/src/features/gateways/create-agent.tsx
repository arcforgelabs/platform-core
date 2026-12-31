import { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  type GatewayTarget as Host,
  type Placement,
  localKey,
} from '../../../gateway-placement'
import plans from '../../../gateway-plans.json'
import {
  AgentCard,
  PurchaseSteps,
  StartingPoint,
} from '../onboarding/purchase-steps'

type Computer = {
  computerId: string
  generation: number
  label: string
  offerId: string
}
const computerKey = (c: Computer) =>
  JSON.stringify(['local', ...localKey({ kind: 'local', ...c })])
type Source = { kind: 'template' | 'import'; id: string; revision: string }
type Quote = {
  orderId: string
  quoteRevision: string
  validUntil: number
  amountMinor: number
  recurringMinor: number
  currency: string
  usageTerms: string
}
type Props = {
  accountId: string
  actorId: string
  grantRevision: string
  source: Source
  offerId: string
  // Prechecked for capacity, compatibility, health and whole-host rights.
  eligible: Host[]
  computers?: Computer[]
  localOnly?: boolean
  name?: string
  onDone?: (order: string, revision: string) => Promise<void>
  onName?: (name: string) => void
  // The authenticated loader must reconcile outstanding orders before
  // rendering. Never substitute null while that lookup is in flight.
  pending: { quote: Quote; placement: Placement } | null
  quote: (request: {
    requestId: string
    source: Source
    placement: Placement
  }) => Promise<Quote>
  // Read only. Unknown outcomes stay locked until definitively reconciled.
  status: (
    orderId: string,
    revision: string
  ) => Promise<'accepted' | 'unaccepted' | 'expired-unaccepted' | 'unknown'>
  accept: (
    orderId: string,
    revision: string
  ) => Promise<'accepted' | 'expired-unaccepted'>
}
export function CreateAgent(props: Props) {
  const { accountId, actorId, grantRevision, source, offerId } = props
  return (
    <Recovery
      key={JSON.stringify([accountId, actorId, grantRevision, source, offerId])}
      {...props}
    />
  )
}
// Clearing a pending order on refresh must not reset an in-flight or
// accepted order to an empty form. A new draft starts a new flow.
function Recovery(props: Props) {
  const revision = props.pending
    ? JSON.stringify([
        props.pending.quote.orderId,
        props.pending.quote.quoteRevision,
      ])
    : null
  const [last, setLast] = useState(revision)
  if (revision && revision !== last) setLast(revision)
  return <Order key={revision ?? last} {...props} />
}
function Order({
  source,
  offerId,
  eligible,
  computers = [],
  localOnly = false,
  name,
  onDone,
  onName,
  quote,
  accept,
  status,
  pending,
}: Props) {
  const [selected, select] = useState(() => {
    if (pending?.placement.kind === 'local')
      return computerKey({ ...pending.placement, label: '' })
    if (pending?.placement.kind !== 'existing')
      return localOnly && computers.length ? computerKey(computers[0]) : ''
    const h = pending.placement.host
    return JSON.stringify([h.computerId, h.gatewayId, h.generation])
  })
  const [requestId, setRequestId] = useState(() => crypto.randomUUID())
  const [offer, setOffer] = useState<Quote | null>(pending?.quote ?? null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [accepted, setAccepted] = useState(false)
  const [submitted, setSubmitted] = useState(!!pending)
  const key = (h: Host) =>
    JSON.stringify([h.computerId, h.gatewayId, h.generation])
  const host = eligible.find((h) => key(h) === selected)
  const machines = computers.filter((c) => localOnly || c.offerId === offerId)
  const computer = machines.find((c) => computerKey(c) === selected)
  const size = computer && plans[computer.offerId as keyof typeof plans]
  const missing = localOnly ? !computer : !!selected && !host && !computer
  async function submit(now: number) {
    if (busy || accepted || (missing && !submitted)) return
    setBusy(true)
    setError('')
    try {
      if (!offer) {
        const placement: Placement = computer
          ? {
              kind: 'local',
              computerId: computer.computerId,
              generation: computer.generation,
              offerId: computer.offerId,
            }
          : host
            ? { kind: 'existing', host }
            : { kind: 'new', offerId }
        setOffer(await quote({ source, placement, requestId }))
      } else {
        if (!submitted && now >= offer.validUntil) {
          setOffer(null)
          setRequestId(crypto.randomUUID())
          setError('This price expired. Request a new quote.')
          return
        }
        setSubmitted(true)
        const result = await (submitted ? status : accept)(
          offer.orderId,
          offer.quoteRevision
        )
        if (result === 'expired-unaccepted') {
          setSubmitted(false)
          setOffer(null)
          setRequestId(crypto.randomUUID())
          setError('This price expired. Request a new quote.')
        } else if (result === 'unaccepted') setSubmitted(false)
        else if (result === 'accepted') setAccepted(true)
        else throw new Error()
      }
    } catch {
      setError('Couldn’t confirm this request. Retry to check the same order.')
    } finally {
      setBusy(false)
    }
  }
  const formatter = offer
    ? new Intl.NumberFormat(undefined, {
        style: 'currency',
        currency: offer.currency,
      })
    : null
  const money = (n: number) =>
    formatter?.format(
      n / 10 ** (formatter.resolvedOptions().maximumFractionDigits ?? 2)
    )
  const [planning, setPlanning] = useState(!!pending)
  const form = (
    <section className='grid max-w-xl gap-5 rounded-md border bg-card p-5'>
      <h2 className='text-xl font-medium'>
        {localOnly ? 'Choose a plan' : 'Create agent'}
      </h2>
      <label className='grid gap-2 text-sm'>
        Gateway
        <select
          className='rounded-md border bg-background p-3'
          disabled={busy || submitted}
          value={selected}
          onChange={(e) => {
            select(e.target.value)
            setOffer(null)
            setError('')
            setRequestId(crypto.randomUUID())
          }}
        >
          {!localOnly && <option value=''>New gateway · Recommended</option>}
          {machines.map((c) => (
            <option key={computerKey(c)} value={computerKey(c)}>
              New gateway on {c.label}
              {localOnly
                ? ' · ' +
                  c.offerId
                    .split('-')
                    .map((word) => word[0].toUpperCase() + word.slice(1))
                    .join(' ')
                : ''}
            </option>
          ))}
          {missing && (
            <option value={selected} disabled>
              Previous gateway unavailable
            </option>
          )}
          {eligible.map((h) => (
            <option key={key(h)} value={key(h)}>
              Share {h.computerId}
            </option>
          ))}
        </select>
      </label>
      {computer && size && (
        <p className='text-sm'>
          Arc Forge Host creates a separate Linux virtual machine on{' '}
          {computer.label}. It uses {size.cpu} vCPUs, {size.memoryGiB} GiB of
          memory, a {size.systemGB} GB system disk and a private 40 GB work
          disk. This computer must stay on for the Gateway to respond.
        </p>
      )}
      {host && (
        <p className='text-sm'>
          Agents on this computer share capacity, desktop and backups.
        </p>
      )}
      {offer && (
        <dl className='grid gap-2 border-y py-4 text-sm'>
          <div className='flex justify-between'>
            <dt>Due now</dt>
            <dd>{money(offer.amountMinor)}</dd>
          </div>
          <div className='flex justify-between'>
            <dt>Recurring charge</dt>
            <dd>{money(offer.recurringMinor)}</dd>
          </div>
          <dt>Usage terms</dt>
          <dd>{offer.usageTerms}</dd>
        </dl>
      )}
      {error && <p role='alert'>{error}</p>}
      {accepted ? (
        <>
          {' '}
          <p role='status'>
            Order accepted. Your agent will appear after verification.
          </p>
          {onDone && offer && (
            <Button
              disabled={busy}
              onClick={async () => {
                setBusy(true)
                setError('')
                try {
                  await onDone(offer.orderId, offer.quoteRevision)
                } catch {
                  setError('Your order was accepted. Try opening Agents again.')
                } finally {
                  setBusy(false)
                }
              }}
            >
              View agents
            </Button>
          )}
        </>
      ) : (
        <Button
          disabled={busy || (missing && !submitted)}
          onClick={() => void submit(Date.now())}
        >
          {busy
            ? 'Checking…'
            : submitted
              ? 'Check order'
              : offer
                ? 'Accept quote'
                : 'Get quote'}
        </Button>
      )}
    </section>
  )
  if (!localOnly) return form
  return (
    <div className='flex w-full flex-col gap-5'>
      <PurchaseSteps step={offer ? 2 : Number(planning)} />
      <div className='grid items-start gap-6 md:grid-cols-[minmax(15rem,1fr)_2fr]'>
        <AgentCard
          agentName={name ?? ''}
          disabled={busy || !!offer || submitted}
          setAgentName={(value) => {
            onName?.(value)
            setRequestId(crypto.randomUUID())
          }}
        />
        {planning ? (
          <div className='space-y-4'>
            {form}
            {!submitted && (
              <Button
                variant='outline'
                disabled={busy}
                onClick={() => {
                  setPlanning(false)
                  setOffer(null)
                  setRequestId(crypto.randomUUID())
                  setError('')
                }}
              >
                Back
              </Button>
            )}
          </div>
        ) : (
          <StartingPoint onNext={() => setPlanning(true)} />
        )}
      </div>
    </div>
  )
}
