import { renderRoute } from '@/test/render-route'
import { afterEach, expect, it, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'

afterEach(async () => {
  vi.unstubAllGlobals()
  await page.viewport(1280, 800)
})

const me = {
  email: 'jordan@acme.example',
  name: 'jordan',
  accountsUrl: null,
  accounts: [{ id: 'cqrs00', name: 'Quarry', role: 'member' }],
}
const request = {
  id: 'sa00000000',
  account: 'cqrs00',
  box: null,
  title: 'Invoice question',
  state: 'open',
  openedBy: 'u1',
  openedName: 'jordan',
  source: 'console',
  created: '2026-11-24T00:00:00Z',
  updated: '2026-11-24T01:00:00Z',
}
const pdf = () =>
  new File(['%PDF-1.7 %%EOF'], 'a-long-invoice-name-for-a-small-screen.pdf', {
    type: 'application/pdf',
  })

type Sent = { path: string; headers: Headers; form: FormData }

async function open(fileMax: number | undefined, answers: (() => Response)[]) {
  const sent: Sent[] = []
  const messages: object[] = []
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const form = init.body as FormData
      sent.push({ path, headers: new Headers(init.headers), form })
      const answer = answers.shift()!()
      if (answer.ok)
        messages.push({
          id: 7,
          author: 'jordan',
          kind: 'customer',
          body: form.get('body'),
          at: request.created,
          file: {
            id: 'f1',
            name: (form.get('file') as File).name,
            type: 'application/pdf',
            size: 1_250_000,
          },
        })
      return answer
    }
    return Response.json(
      path.includes('/tickets/' + request.id)
        ? { ticket: request, messages, replyKeys: true, fileMax }
        : { tickets: [request] }
    )
  })
  const s = await renderRoute('/support?account=cqrs00&ticket=' + request.id, {
    me,
    claws: [],
  })
  await expect.element(s.getByLabelText('Reply')).toBeVisible()
  const input = () =>
    s.container.ownerDocument.querySelector<HTMLInputElement>(
      'input[type=file]'
    )!
  return { s, sent, input }
}

it('sends a file on a phone, keeps it after a failure and retries the same request', async () => {
  await page.viewport(375, 812)
  const { s, sent, input } = await open(10_000_000, [
    () => Response.json({ error: 'Send again soon.' }, { status: 503 }),
    () => Response.json({ ok: true, messageId: 7 }, { status: 201 }),
  ])
  await expect
    .element(s.getByRole('button', { name: 'Attach file' }))
    .toBeVisible()
  await userEvent.upload(input(), pdf())
  const remove = s.getByRole('button', { name: 'Remove file' })
  await expect.element(remove).toBeInViewport({ ratio: 1 })
  const send = s.getByRole('button', { name: 'Send', exact: true })
  await expect.element(send).toBeInViewport({ ratio: 1 })
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(375)
  await send.click()
  await expect.element(s.getByText('Send again soon.')).toBeVisible()
  // No local success: the file is still in the form, not in the conversation.
  await expect.element(remove).toBeVisible()
  expect(document.querySelector('a[download]')).toBeNull()
  await send.click()
  const link = s.getByRole('link', { name: /a-long-invoice-name.*1\.3 MB/ })
  await expect.element(link).toBeVisible()
  await expect
    .element(link)
    .toHaveAttribute('href', '/api/accounts/cqrs00/tickets/sa00000000/files/f1')
  await expect.element(remove).not.toBeInTheDocument()
  expect(document.body.textContent).not.toContain('[File]')
  expect(sent).toHaveLength(2)
  expect(sent[0].path).toMatch(/\/sa00000000\/files$/)
  expect(sent[0].headers.get('x-arcforge-upload')).toBe('1')
  expect(sent[1].form.get('requestId')).toBe(sent[0].form.get('requestId'))
  expect((sent[1].form.get('file') as File).name).toBe(pdf().name)
})

it('refuses a wrong type or size before it sends', async () => {
  const { s, sent, input } = await open(10, [])
  const alert = s.getByText(/Choose a PDF or plain text file/)
  await userEvent.upload(input(), pdf())
  await expect.element(alert).toBeVisible()
  await userEvent.upload(input(), new File(['ok'], 'notes.txt'))
  await expect.element(alert).not.toBeInTheDocument()
  await expect.element(s.getByText('notes.txt')).toBeVisible()
  await s.getByRole('button', { name: 'Remove file' }).click()
  await expect.element(s.getByText('notes.txt')).not.toBeInTheDocument()
  await userEvent.upload(input(), new File(['MZ'], 'a.exe'))
  await expect.element(alert).toBeVisible()
  expect(sent).toEqual([])
})

it('offers images only while files are off', async () => {
  const { s, input } = await open(undefined, [])
  await expect
    .element(s.getByRole('button', { name: 'Attach image' }))
    .toBeVisible()
  expect(input().accept).toBe('image/png,image/jpeg,image/webp')
  await userEvent.upload(input(), pdf())
  await expect.element(s.getByText(/Choose a PNG, JPEG or WebP/)).toBeVisible()
})
