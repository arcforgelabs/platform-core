import { useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { useNavigate } from '@tanstack/react-router'
import { Upload, X } from 'lucide-react'
import { illustrations } from '@/lib/agent-palette'
import { consolePreview } from '@/lib/console-preview'
import { OpenClawMark } from '@/components/openclaw-mark'
import './new-agent.css'

export type Identity = {
  name: string
  avatar: string
  template?: import('../customize/template-browser').Release
}
const art = (id: string) => '/lobsterdex/' + id + '.svg'
const modes = ['Blobster', 'Generate', 'Upload'] as const
function generate(prompt: string, seed: number) {
  const hash = Array.from(prompt).reduce(
    (n, c) => (Math.imul(31, n) + c.charCodeAt(0)) >>> 0,
    seed
  )
  const color =
    prompt
      .toLowerCase()
      .match(
        /\b(red|green|blue|coral|purple|orange|gold|pink|teal|violet|cyan)\b/
      )?.[0] ?? 'hsl(' + (hash % 360) + ',75%,62%)'
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><g fill="${color}"><path d="M48 22V9h4v13"/><circle cx="50" cy="9" r="6"/><rect x="3" y="43" width="94" height="24" rx="9"/><rect x="12" y="20" width="76" height="68" rx="${14 + (hash % 20)}"/></g><rect x="21" y="33" width="58" height="34" rx="15" fill="#161b28"/><g fill="white"><circle cx="36" cy="50" r="${4 + (seed % 3)}"/><circle cx="64" cy="50" r="${4 + (seed % 3)}"/></g><path d="M42 74q8 ${5 + (seed % 7)} 16 0" fill="none" stroke="#161b28" stroke-width="3" stroke-linecap="round"/></svg>`
  return 'data:image/svg+xml,' + encodeURIComponent(svg)
}
async function resized(file: File) {
  if (
    !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) ||
    file.size > 5 * 1024 * 1024
  )
    throw Error()
  const source = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(Error())
    reader.readAsDataURL(file)
  })
  const image = new Image()
  image.src = source
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve()
    image.onerror = () => reject(Error())
  })
  const width = image.naturalWidth,
    height = image.naturalHeight
  if (!width || !height || width * height > 24000000) throw Error()
  const ratio = 256 / Math.max(width, height)
  const bitmap = await createImageBitmap(image, {
    resizeWidth: Math.max(1, Math.round(width * ratio)),
    resizeHeight: Math.max(1, Math.round(height * ratio)),
    resizeQuality: 'high',
  })
  try {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 256
    const w = bitmap.width,
      h = bitmap.height
    const context = canvas.getContext('2d')
    if (!context) throw Error()
    context.drawImage(bitmap, (256 - w) / 2, (256 - h) / 2, w, h)
    return canvas.toDataURL()
  } finally {
    bitmap.close()
  }
}

export function NewAgent({
  initial,
  onBrowse,
  editing,
  onCancelEdit,
  onReview,
}: {
  onBrowse: (d: Identity) => void
  editing: boolean
  initial: Identity
  onCancelEdit: () => void
  onReview: (identity: Identity) => void
}) {
  const navigate = useNavigate()
  const [draft, set] = useState(initial)
  const [mode, tab] = useState<(typeof modes)[number]>('Blobster')
  const [prompt, describe] = useState('')
  const [candidate, choose] = useState('')
  const [busy, loading] = useState(false)
  const [error, fail] = useState(false)
  const seed = useRef(0)
  const name = useRef<HTMLInputElement>(null)
  const generateFirst = mode === 'Generate' && !candidate
  const disabled = busy || !(generateFirst ? prompt.trim() : draft.name.trim())
  function select(avatar: string) {
    set({ ...draft, avatar })
  }
  function create() {
    if (disabled) return
    if (generateFirst) {
      const next = generate(prompt, ++seed.current)
      choose(next)
      select(next)
      return
    }
    onReview({ ...draft, name: draft.name.trim() })
  }
  async function upload(file: File) {
    loading(true)
    fail(false)
    try {
      const avatar = await resized(file)
      set((old) => ({ ...old, avatar }))
    } catch {
      fail(true)
    } finally {
      loading(false)
    }
  }
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && editing) {
          onCancelEdit()
          return
        }
        if (!open) void navigate({ to: '/agents', replace: true })
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className='new-agent-shade' />
        <Dialog.Content
          className='new-agent'
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => {
            e.preventDefault()
            name.current?.focus()
          }}
        >
          <header>
            <Dialog.Title className='me-auto'>New agent</Dialog.Title>
            {consolePreview && (
              <button
                type='button'
                className='template-link'
                disabled={busy}
                onClick={() => onBrowse(draft)}
              >
                <OpenClawMark outline /> Browse templates
              </button>
            )}
            <Dialog.Close aria-label='Close'>
              <X />
            </Dialog.Close>
          </header>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              create()
            }}
          >
            <div className='identity-body'>
              <div className='identity-preview'>
                {draft.avatar ? (
                  <img src={draft.avatar} alt='Selected avatar' />
                ) : (
                  <span />
                )}
              </div>
              {draft.template && (
                <p className='truncate text-center'>{draft.template.name}</p>
              )}
              <input
                ref={name}
                aria-label='Display name'
                placeholder='Name your agent'
                maxLength={40}
                value={draft.name}
                onChange={(e) => set({ ...draft, name: e.target.value })}
              />
              <div className='identity-modes'>
                {modes.map((m) => (
                  <button
                    type='button'
                    key={m}
                    aria-pressed={mode === m}
                    disabled={busy}
                    onClick={() => {
                      tab(m)
                      fail(false)
                      choose('')
                    }}
                  >
                    {m}
                  </button>
                ))}
              </div>
              {mode === 'Blobster' ? (
                <div
                  className='identity-grid'
                  role='group'
                  aria-label='Blobster avatars'
                >
                  {illustrations.map((id) => (
                    <button
                      key={id}
                      aria-label={id}
                      title={id}
                      aria-pressed={draft.avatar === art(id)}
                      type='button'
                      onClick={() =>
                        select(draft.avatar === art(id) ? '' : art(id))
                      }
                    >
                      <img alt='' src={art(id)} />
                    </button>
                  ))}
                </div>
              ) : mode === 'Generate' ? (
                <div className='identity-option'>
                  <textarea
                    aria-label='Avatar prompt'
                    placeholder='Describe your avatar'
                    maxLength={400}
                    value={prompt}
                    onChange={(e) => {
                      describe(e.target.value)
                      if (candidate) {
                        select('')
                        choose('')
                      }
                    }}
                  />
                  <p>Local robot generator · Try a colour like teal or gold.</p>
                  {candidate && (
                    <button
                      type='button'
                      onClick={() => {
                        const next = generate(prompt, ++seed.current)
                        choose(next)
                        select(next)
                      }}
                    >
                      Generate again
                    </button>
                  )}
                </div>
              ) : (
                <div className='identity-option'>
                  <label>
                    <Upload />
                    {busy ? 'Reading image…' : 'Choose image'}
                    <input
                      type='file'
                      className='sr-only'
                      aria-label='Upload image'
                      accept='image/png,image/jpeg,image/webp'
                      disabled={busy}
                      onChange={(e) => {
                        const file = e.target.files?.[0]
                        e.target.value = ''
                        if (file) void upload(file)
                      }}
                    />
                  </label>
                  <p>PNG, JPEG or WebP · Up to 5 MB</p>
                  {error && (
                    <p role='alert'>Choose a valid image under 5 MB.</p>
                  )}
                </div>
              )}
            </div>
            <footer>
              <Dialog.Close type='button'>Cancel</Dialog.Close>
              <button type='submit' disabled={disabled}>
                {generateFirst
                  ? 'Generate'
                  : consolePreview
                    ? 'Create'
                    : 'Continue'}
              </button>
            </footer>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
