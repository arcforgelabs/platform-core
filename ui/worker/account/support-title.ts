import { localTitle } from './local-title'

// The utility service has no tools or access to ticket actions. Pass only
// recognised symptom words. Never forward names, links, IDs or message text.
export type TitleModel = (request: {
  symptoms: string
  tools: never[]
  signal: AbortSignal
}) => Promise<string>

const vocabulary = new Set(
  'agent backup billing cannot charged code connect connection disconnected down error failed fails frozen invoice login lost messages missing offline open payment replies reply responding sign slow stopped timeout unable update working'.split(
    ' '
  )
)

export async function supportTitle(body: string, model?: TitleModel) {
  const fallback = 'Support request'
  if (!model) return localTitle(body)
  const words = body
    .slice(0, 240)
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/[.,!?]$/, ''))
    .filter((w) => vocabulary.has(w))
    .slice(0, 12)
  if (words.length < 2) return fallback
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const result = await Promise.race([
      model({
        symptoms: words.join(' '),
        tools: [],
        signal: controller.signal,
      }),
      new Promise<string>((resolve) => {
        timer = setTimeout(() => {
          resolve('')
          controller.abort()
        }, 1200)
      }),
    ])
    // Restrict output to the terms actually supplied. An arbitrary model
    // response must never become an instruction, a link or an access request.
    if (
      !result ||
      result.length > 80 ||
      !/^[A-Za-z]+(?: [A-Za-z]+){1,11}$/.test(result)
    )
      return fallback
    return result
      .toLowerCase()
      .split(' ')
      .every((word) => words.includes(word))
      ? result
      : fallback
  } catch {
    return fallback
  } finally {
    clearTimeout(timer)
  }
}
