import { describe, expect, it } from 'vitest'
import { boxStatuses, gatewayCheck } from './box-status'

const read = JSON.stringify({
  url: 'https://prometheus.example.grafana.net/api/prom',
  user: '123',
  token: 'glc_test',
})

// A Grafana stand-in: the "now" query (probe_success) and the "seen" query
// (up over a day) each answer with their own boxes.
function grafana(
  now: Record<string, string>,
  seen: Record<string, string>,
  past: Record<string, [number, string][]> = {}
) {
  const asked: string[] = []
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input))
    asked.push(url.pathname)
    expect(new Headers(init?.headers).get('authorization')).toBe(
      `Basic ${btoa('123:glc_test')}`
    )
    const q = url.searchParams.get('query') ?? ''
    if (url.pathname.endsWith('/query_range'))
      return Response.json({
        status: 'success',
        data: {
          result: Object.entries(past).map(([box, values]) => ({
            metric: { box },
            values,
          })),
        },
      })
    const rows = q.includes('probe_success') ? now : seen
    return Response.json({
      status: 'success',
      data: {
        result: Object.entries(rows).map(([box, v]) => ({
          metric: { box },
          value: [0, v],
        })),
      },
    })
  }) as typeof fetch
  return { fetcher, asked }
}

describe('gatewayCheck', () => {
  it('reads the sample time of the latest successful check for this instance only', async () => {
    const metric =
      'probe_success{collector="alloy-status",box="cqrs00",host="prod-gw-cqrs00-01"}'
    let query = ''
    const fetcher = (async (input: RequestInfo | URL) => {
      query = new URL(String(input)).searchParams.get('query') ?? ''
      return Response.json({
        data: {
          result: [{ metric: { box: 'cqrs00' }, value: [200, '123.5'] }],
        },
      })
    }) as typeof fetch
    expect(
      await gatewayCheck({ BOX_STATUS_READ: read }, 'cqrs00', fetcher)
    ).toBe(123.5)
    expect(query).toBe(`timestamp(${metric}) and (${metric} == 1)`)
  })
  it('returns no proof for missing data, another box or a failed reader', async () => {
    for (const fetcher of [
      grafana({}, {}).fetcher,
      grafana({ b4x9tz: '123' }, {}).fetcher,
      (async () => {
        throw new Error('offline')
      }) as typeof fetch,
    ]) {
      expect(
        await gatewayCheck({ BOX_STATUS_READ: read }, 'cqrs00', fetcher)
      ).toBeNull()
    }
  })
})

describe('boxStatuses', () => {
  it('is online when the Gateway answers, offline on probe failure, unknown on missing telemetry', async () => {
    const g = grafana({ b1: '1', b2: '0' }, { b1: '1', b2: '1', b3: '1' })
    const out = await boxStatuses(
      { BOX_STATUS_READ: read },
      ['b1', 'b2', 'b3', 'b4'],
      g.fetcher
    )
    expect(
      Object.fromEntries([...out].map(([box, s]) => [box, s.status]))
    ).toEqual({
      b1: 'online',
      b2: 'offline',
    })
    expect(g.asked).toEqual([
      '/api/prom/api/v1/query',
      '/api/prom/api/v1/query_range',
    ])
  })

  it('gives each box its checks from its first point, with a gap as unknown', async () => {
    const end = 1_800_000_000 - (1_800_000_000 % 60)
    const t = (back: number) => end - back * 60
    const g = grafana(
      { b1: '0' },
      {},
      {
        b1: [
          [t(3), '1'],
          [t(1), '1'],
          [t(0), '0'],
        ],
      }
    )
    const out = await boxStatuses(
      { BOX_STATUS_READ: read },
      ['b1'],
      g.fetcher,
      end * 1000 + 30_000
    )
    expect(out.get('b1')).toEqual({
      status: 'offline',
      checks: [
        { at: new Date(t(3) * 1000).toISOString(), state: 'ok' },
        { at: new Date(t(2) * 1000).toISOString(), state: 'unknown' },
        { at: new Date(t(1) * 1000).toISOString(), state: 'ok' },
        { at: new Date(t(0) * 1000).toISOString(), state: 'down' },
      ],
    })
  })

  it('gives no status without a token or when Grafana fails, never a false offline', async () => {
    const g = grafana({ b1: '1' }, { b1: '1' })
    expect((await boxStatuses({}, ['b1'], g.fetcher)).size).toBe(0)
    expect(g.asked).toEqual([])

    const failing = (async () =>
      new Response('no', { status: 503 })) as typeof fetch
    expect(
      (await boxStatuses({ BOX_STATUS_READ: read }, ['b1'], failing)).size
    ).toBe(0)
  })

  it('refuses a read value that is not a Grafana query base', async () => {
    const g = grafana({ b1: '1' }, { b1: '1' })
    const bad = JSON.stringify({
      url: 'http://evil.test',
      user: 'u',
      token: 't',
    })
    expect(
      (await boxStatuses({ BOX_STATUS_READ: bad }, ['b1'], g.fetcher)).size
    ).toBe(0)
    expect(g.asked).toEqual([])
  })
})
