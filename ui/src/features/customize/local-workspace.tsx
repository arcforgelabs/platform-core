import { Link, useLocation, useNavigate } from '@tanstack/react-router'
import {
  CirclePlus,
  Bot,
  Plug,
  Sparkles,
  LayoutTemplate,
  Settings,
  ChevronDown,
} from 'lucide-react'
import { useClaws } from '@/lib/api'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuItem,
} from '@/components/ui/dropdown-menu'
import { LoadingItems } from '@/components/ui/skeleton'
import { AgentAvatar } from '@/components/agent-avatar'
import { useOrganisation } from '@/components/layout/use-organisation'
import { Page } from '@/components/page'
import { CustomizePage } from './index'
import { Personality, type Release } from './template-browser'
import { ToolIcon } from './tool-icon'
import { ToolWorkspace, type LocalTools } from './tool-workspace'
import { useInventory } from './use-inventory'

const sections = [
  ['plugins', 'Plugins', Plug],
  ['skills', 'Skills', Sparkles],
  ['templates', 'Templates', LayoutTemplate],
] as const
export function CustomizeAgentMenu() {
  const { account, agent, choices, section } = useInventory()
  const { canCreate } = useOrganisation()
  const { data: claws } = useClaws()
  const navigate = useNavigate()
  const { search } = useLocation()
  function icon(id?: string) {
    const claw = claws?.find((c) => c.name === id)
    return claw ? (
      <AgentAvatar claw={claw} className='size-6 object-contain' />
    ) : (
      <Bot size={18} />
    )
  }
  const selectedLabel =
    agent &&
    choices.some((a) => a.agentId !== agent.agentId && a.label === agent.label)
      ? agent.label + ' · ' + agent.computerId
      : agent?.label
  if (!choices.length && !canCreate) return null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={agent ? 'Agent menu, ' + selectedLabel : 'Agent menu'}
        title={selectedLabel ?? 'Select agent'}
        className='inline-flex h-9 max-w-44 shrink-0 items-center gap-1.5 rounded-xl bg-card ps-2 pe-3 text-sm transition-colors hover:bg-muted data-[state=open]:bg-muted'
      >
        <span className='grid size-7 place-items-center rounded-full bg-background'>
          {icon(agent?.agentId)}
        </span>
        <span className='truncate'>{selectedLabel ?? 'Agent'}</span>
        <ChevronDown className='size-3.5 shrink-0 text-muted-foreground' />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        aria-label='Agent menu'
        align='end'
        side='bottom'
        sideOffset={5}
        collisionPadding={4}
        className='w-[300px] max-w-[calc(100vw-16px)] rounded-2xl border-0 bg-popover/95 p-1 shadow-xl backdrop-blur-xl'
      >
        <DropdownMenuLabel className='px-2 pt-1.5 pb-2 text-[11px] tracking-wide text-muted-foreground uppercase'>
          Agents
        </DropdownMenuLabel>
        {canCreate && (
          <DropdownMenuItem
            asChild
            className='mb-0.5 h-9 gap-3 rounded-[10px] px-2.5 text-sm text-muted-foreground'
          >
            <Link to='/create-agent' search={{ account }}>
              <CirclePlus className='size-5' />
              New agent
            </Link>
          </DropdownMenuItem>
        )}

        {choices.map((a) => (
          <DropdownMenuItem
            aria-current={agent?.agentId === a.agentId}
            className='h-9 gap-2 rounded-[10px] px-1.5 aria-[current=true]:bg-foreground/[0.06] aria-[current=true]:font-semibold'
            key={a.agentId}
            onSelect={() => {
              void navigate({
                to: '/customize',
                search: {
                  account,
                  agent: a.agentId,
                  section,
                  template:
                    section === 'templates' && 'template' in search
                      ? search.template
                      : undefined,
                },
              })
            }}
          >
            <span
              className={
                'grid size-7 shrink-0 place-items-center rounded-full bg-background ' +
                (agent?.agentId === a.agentId ? 'ring-1 ring-primary/70' : '')
              }
            >
              {icon(a.agentId)}
            </span>
            <span className='truncate'>{a.label}</span>{' '}
            {/* Two computers can use the same OpenClaw agent ID. */}
            {choices.some(
              (b) => b.agentId !== a.agentId && b.label === a.label
            ) && (
              <span className='ms-auto truncate ps-2 text-xs font-normal text-muted-foreground'>
                {a.computerId}
              </span>
            )}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
export function CustomizeNav({
  close,
  readOnly,
}: {
  close: () => void
  readOnly?: boolean
}) {
  const { account, agent, section, page, loading } = useInventory()
  const { hash } = useLocation()
  const plugins = page?.view.plugins?.data ?? []
  const tools = (page?.view as { localTools?: LocalTools } | undefined)
    ?.localTools
  const byId = new Map(
    tools?.catalog.filter((t) => t.kind === 'plugin').map((t) => [t.ref, t])
  )
  const row =
    'flex h-8 items-center gap-2.5 rounded-[10px] px-3 text-[13px] transition-colors hover:bg-foreground/[0.055] hover:text-foreground '
  return (
    <div className='min-h-0 flex-1 [scrollbar-gutter:stable] space-y-0.5 overflow-y-auto pb-3'>
      {(readOnly ? sections.slice(0, 2) : sections).map(
        ([key, label, Icon]) => (
          <Link
            key={key}
            to='/customize'
            search={{ account, agent: agent?.agentId, section: key }}
            onClick={close}
            className={
              row +
              (section === key && !hash.startsWith('plugin-')
                ? 'bg-foreground/[0.08] font-semibold text-strong'
                : 'text-muted-foreground')
            }
          >
            <Icon size={15} strokeWidth={1.6} />
            {label}
          </Link>
        )
      )}
      {loading && !page && (
        <LoadingItems
          layout='rail'
          count={7}
          label='Loading installed plugins…'
        />
      )}
      {!!plugins.length && (
        <>
          <h3 className='px-3 pt-5 pb-2 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase'>
            Installed
          </h3>
          {plugins.map(({ id }) => {
            const tool = byId.get(id)
            const label = tool?.label ?? id
            return (
              <Link
                key={id}
                to='/customize'
                search={{ account, agent: agent?.agentId, section: 'plugins' }}
                hash={'plugin-' + id}
                onClick={close}
                className={
                  row +
                  (hash === 'plugin-' + id
                    ? 'bg-foreground/[0.08] text-strong'
                    : 'text-muted-foreground')
                }
              >
                <ToolIcon id={id} label={label} icon={tool?.icon} />
                <span className='truncate'>{label}</span>
              </Link>
            )
          })}
        </>
      )}
    </div>
  )
}
export function LocalCustomize() {
  const { hash } = useLocation()
  const { agent, section, page, loading, error } = useInventory()
  const applied = (page?.view as { appliedTemplate?: Release } | undefined)
    ?.appliedTemplate
  const tools = (page?.view as { localTools?: LocalTools } | undefined)
    ?.localTools
  const label =
    section === 'settings'
      ? 'Agent settings'
      : (sections.find((s) => s[0] === section)?.[1] ?? 'Plugins')
  return (
    <Page
      title={label}
      plainHeader
      hideHeading={
        section === 'plugins' && !!tools && hash.startsWith('plugin-')
      }
      narrow={section === 'settings'}
      actions={
        section === 'settings' || !agent || !tools ? (
          <CustomizeAgentMenu />
        ) : (
          <Link
            className='grid size-9 place-items-center rounded-xl text-muted-foreground hover:bg-muted hover:text-foreground'
            title='Agent settings'
            aria-label='Agent settings'
            to='/customize'
            search={{
              account: page?.accountId,
              agent: agent.agentId,
              section: 'settings',
            }}
          >
            <Settings size={17} />
          </Link>
        )
      }
    >
      {loading ? (
        <LoadingItems label='Loading settings…' />
      ) : page && agent && tools ? (
        <div className='grid gap-7'>
          <ToolWorkspace
            picker={<CustomizeAgentMenu />}
            key={JSON.stringify([
              page.accountId,
              page.actorId,
              page.grantRevision,
              page.view.target,
              section,
            ])}
            page={page}
            tools={tools}
            section={section}
            name={agent.label}
          />
          {section === 'settings' && applied && (
            <article key={agent.agentId} className='grid gap-5'>
              <h2 className='font-semibold'>
                {applied.name}{' '}
                <span className='text-sm text-muted-foreground'>
                  v{applied.version}
                </span>
              </h2>
              <p className='text-sm'>{applied.summary}</p>
              {applied.soul && (
                <Personality text={applied.soul} summary={applied.summary} />
              )}
              {(['skill', 'plugin'] as const).map((kind) => {
                const items = applied.dependencies?.filter(
                  (d) => d.kind === kind
                )
                const section = kind === 'skill' ? 'skills' : 'plugins'
                return items?.length ? (
                  <section key={kind}>
                    <Link
                      className='text-sm font-semibold capitalize hover:underline'
                      to='/customize'
                      search={{
                        account: page?.accountId,
                        agent: agent.agentId,
                        section,
                      }}
                    >
                      {section}
                    </Link>
                    <ul className='mt-2 divide-y rounded-xl bg-card px-4'>
                      {items.map((d) => (
                        <li
                          className='flex justify-between gap-2 py-3 text-sm'
                          key={d.label}
                        >
                          {d.label}
                          <span className='text-muted-foreground'>
                            {d.version}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </section>
                ) : null
              })}
            </article>
          )}
        </div>
      ) : page && agent ? (
        <CustomizePage
          {...page}
          externalSection={label}
          agentLabel={agent.label}
          computerLabel={agent.computerId}
          picker={null}
        />
      ) : (
        <p role='status'>
          {error || agent
            ? 'Agent settings are unavailable.'
            : 'Choose an available agent to customize.'}
        </p>
      )}
    </Page>
  )
}
