import { useState } from 'react'
import {
  CalendarDays,
  Sheet,
  Brain,
  KeyRound,
  Globe,
  ShieldCheck,
  Network,
  Mic,
  Cloud,
  MessagesSquare,
  Terminal,
  Search,
  FileText,
  Blocks,
  Cpu,
  LayoutDashboard,
  Sparkles,
  CodeXml,
  Image,
  Plug,
} from 'lucide-react'

const categories: [RegExp, typeof Plug, string][] = [
  [/memory|wiki|notes|recall/, Brain, 'text-violet-400'],
  [/password|auth|secret|keychain/, KeyRound, 'text-sky-400'],
  [/github|code|copilot|gitlab/, CodeXml, 'text-indigo-400'],
  [/workboard|canvas|board/, LayoutDashboard, 'text-orange-400'],
  [/review|security|guard|policy/, ShieldCheck, 'text-emerald-400'],
  [/search|research|finder/, Search, 'text-sky-400'],
  [/browser|web|http/, Globe, 'text-blue-400'],
  [/speech|audio|voice|music|apple-fm/, Mic, 'text-pink-400'],
  [/image|photo|video/, Image, 'text-teal-400'],
  [/cloud|azure|aws/, Cloud, 'text-orange-400'],
  [
    /slack|telegram|signal|discord|chat|message|whatsapp|matrix|teams/,
    MessagesSquare,
    'text-emerald-400',
  ],
  [/network|router|a2a|connect|bonjour|proxy|bridge/, Network, 'text-cyan-400'],
  [/file|pdf|document|summary/, FileText, 'text-blue-400'],
  [/shell|terminal|computer|exec|command/, Terminal, 'text-green-400'],
  [
    /anthropic|openai|gemini|model|alibaba|advisor|gpt|claude|ollama|deepseek|mistral/,
    Sparkles,
    'text-amber-400',
  ],
  [/agent|device|node|runtime/, Cpu, 'text-violet-400'],
  [/tool|skill|plugin/, Blocks, 'text-teal-400'],
]
export function ToolIcon({
  id,
  label,
  icon,
  large = false,
}: {
  id: string
  label: string
  icon?: string
  large?: boolean
}) {
  const src =
    icon ?? (id.toLowerCase() === 'github' ? '/plugin-github.svg' : undefined)
  const category = categories.find(([pattern]) =>
    pattern.test((id + ' ' + label).toLowerCase())
  )
  const Icon = category?.[1] ?? Plug
  const [failed, setFailed] = useState<string>()
  const tile = large ? 'size-8 rounded-lg' : 'size-[18px] rounded-[5px]'
  const color =
    id === 'Sheets'
      ? 'bg-emerald-600 text-white'
      : id === 'Calendar'
        ? 'bg-blue-500 text-white'
        : 'bg-foreground/10 text-foreground'
  return (
    <span
      aria-hidden
      className={
        'grid shrink-0 place-items-center overflow-hidden ' + tile + ' ' + color
      }
    >
      {src && src !== failed ? (
        <img
          alt=''
          loading='lazy'
          className={
            'size-full object-contain ' +
            (id === 'GitHub' || id === 'Slack' ? 'bg-white p-[8%]' : '')
          }
          src={src}
          onError={() => setFailed(src)}
        />
      ) : id === 'Calendar' ? (
        <CalendarDays className='size-3/4' />
      ) : id === 'Sheets' ? (
        <Sheet className='size-3/4' />
      ) : id === 'Google Drive' ? (
        <svg viewBox='0 0 24 24' className='size-full bg-white p-[8%]'>
          <path fill='#0F9D58' d='M0 15 8 1h8L4 22z' />
          <path fill='#FFBA00' d='M8 1h8l8 14h-8z' />
          <path fill='#4285F4' d='M4 22l4-7h16l-4 7z' />
        </svg>
      ) : (
        <Icon
          className={'size-3/4 ' + (category?.[2] ?? 'text-muted-foreground')}
        />
      )}
    </span>
  )
}
