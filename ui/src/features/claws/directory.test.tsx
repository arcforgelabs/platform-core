import '@/styles/index.css'
import { renderRoute } from '@/test/render-route'
import { expect, it, onTestFinished } from 'vitest'
import { page } from 'vitest/browser'

it('keeps portrait gallery cards at every width without a layout selector', async () => {
  const { innerWidth, innerHeight } = window
  localStorage.setItem('agents-view', 'list')
  try {
    const s = await renderRoute('/agents', {
      claws: [
        {
          name: 'acme',
          label: 'Acme assistant',
          url: 'https://acme.example.test/',
          status: 'online',
        },
      ],
    })
    await expect
      .element(s.getByRole('link', { name: 'Open Acme assistant' }))
      .toBeVisible()
    expect(
      s.getByRole('button', { name: 'Tune gallery' }).elements()
    ).toHaveLength(0)
    await expect
      .element(s.getByRole('tablist', { name: 'View' }))
      .not.toBeInTheDocument()
    await expect
      .element(s.getByRole('group', { name: 'Agent layout' }))
      .not.toBeInTheDocument()
    for (const name of ['Directory', 'Portfolio', 'Board'])
      await expect
        .element(s.getByRole('button', { name }))
        .not.toBeInTheDocument()
    for (const width of [1467, 602, 375, 320]) {
      await page.viewport(width, 900)
      const card = s
        .getByRole('link', { name: 'Open Acme assistant' })
        .element()
        .closest('[data-slot="card"]')!
      expect(
        card.querySelector('.agent-artwork')!.getBoundingClientRect().bottom
      ).toBeLessThan(card.querySelector('h3')!.getBoundingClientRect().top)
      expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth)
    }
  } finally {
    localStorage.removeItem('agents-view')
    await page.viewport(innerWidth, innerHeight)
  }
})

it('shares one pointer position across cards at different radii', async () => {
  const key = 'agents.gallery.tuning.v1'
  const old = localStorage.getItem(key)
  localStorage.removeItem(key)
  onTestFinished(() => {
    if (old === null) localStorage.removeItem(key)
    else localStorage.setItem(key, old)
  })
  const s = await renderRoute('/agents?gallery=studio', {
    claws: [
      {
        name: 'acme',
        label: 'Acme',
        url: 'https://acme.example.test/',
        status: 'online',
      },
      {
        name: 'studio',
        label: 'Studio',
        url: 'https://studio.example.test/',
        status: 'online',
      },
    ],
  })
  const open = s.getByRole('link', { name: 'Open Acme' })
  await expect.element(open).toBeVisible()
  await s.getByRole('button', { name: 'Tune gallery' }).click()
  const pointer = s.getByRole('switch', { name: 'Pointer glow' })
  await expect.element(pointer).toHaveAttribute('aria-checked', 'false')
  await pointer.click()
  await s.getByRole('button', { name: 'Close tuning' }).click()
  const card = open.element().closest<HTMLElement>('[data-slot="card"]')!
  const layer = card.querySelector<HTMLElement>('.gallery-light')!
  const bounds = card.getBoundingClientRect()
  for (const radius of [24, 60]) {
    card.style.setProperty('--gallery-radius', radius + 'px')
    const clientX = bounds.left + radius + 10
    const clientY = bounds.top + 80
    card.dispatchEvent(
      new PointerEvent('pointermove', {
        bubbles: true,
        pointerType: 'mouse',
        clientX,
        clientY,
      })
    )
    await new Promise(requestAnimationFrame)
    const rect = layer.getBoundingClientRect()
    const style = getComputedStyle(layer)
    expect(getComputedStyle(layer, '::after').backgroundImage).toContain(
      // Bubble paints at 78% of the tracking radius.
      (radius * 78) / 100 + 'px at'
    )
    expect(parseFloat(style.getPropertyValue('--pointer-x'))).toBeCloseTo(
      clientX - rect.left,
      0
    )
    expect(parseFloat(style.getPropertyValue('--pointer-y'))).toBeCloseTo(
      clientY - rect.top,
      0
    )
  }

  const second = s
    .getByRole('link', { name: 'Open Studio' })
    .element()
    .closest<HTMLElement>('[data-slot="card"]')!
  const nextLayer = second.querySelector<HTMLElement>('.gallery-light')!
  const next = nextLayer.getBoundingClientRect()
  second.dispatchEvent(
    new PointerEvent('pointermove', {
      bubbles: true,
      pointerType: 'mouse',
      clientX: next.left + 50,
      clientY: next.top + 50,
    })
  )
  await new Promise(requestAnimationFrame)
  const point = (el: HTMLElement, axis: 'x' | 'y') => {
    const style = getComputedStyle(el)
    return (
      el.getBoundingClientRect()[axis] +
      parseFloat(style.getPropertyValue('--pointer-' + axis)) +
      parseFloat(style.getPropertyValue('--t' + axis))
    )
  }
  for (const axis of ['x', 'y'] as const)
    expect(point(layer, axis)).toBeCloseTo(point(nextLayer, axis), 2)
})

it('keeps the primary trace and provides the same controls for five statuses', async () => {
  const key = 'agents.gallery.tuning.v1.primary'
  const old = localStorage.getItem(key)
  onTestFinished(() => {
    if (old === null) localStorage.removeItem(key)
    else localStorage.setItem(key, old)
  })
  const s = await renderRoute('/agents?gallery=tune', {
    claws: [
      {
        name: 'acme',
        label: 'Acme',
        primary: true,
        url: 'https://acme.example.test/',
        status: 'online',
      },
    ],
  })
  await s.getByRole('button', { name: 'Tune gallery' }).click()
  await expect
    .element(s.getByRole('switch', { name: 'Ambient glow' }))
    .not.toBeInTheDocument()
  await expect
    .element(s.getByRole('img', { name: 'Acme is your primary agent' }))
    .toHaveAttribute('data-marker', 'Corner trace')
  await expect
    .element(s.getByRole('slider', { name: 'Portrait brightness' }))
    .not.toBeInTheDocument()
  await expect
    .element(s.getByRole('switch', { name: 'Full colour portrait' }))
    .toBeVisible()
  for (const name of [
    'Online',
    'Status unknown',
    'Offline',
    'Updating',
    'Disconnected',
  ]) {
    await s
      .getByRole('group', { name: 'Agent status' })
      .getByRole('button', { name, exact: true })
      .click()
    for (const phase of ['Resting', 'Hover']) {
      for (const label of ['glow brightness', 'background opacity']) {
        await expect
          .element(s.getByRole('slider', { name: phase + ' ' + label }))
          .toBeVisible()
      }
    }
  }
  for (const name of ['Agent colour on hover', 'Agent colour on selection']) {
    await expect.element(s.getByRole('switch', { name })).toBeVisible()
  }
  await expect
    .element(s.getByRole('slider', { name: 'Border thickness' }))
    .toBeVisible()
  await expect
    .element(s.getByRole('radio', { name: 'Crown' }))
    .not.toBeInTheDocument()
  const studio = await renderRoute('/agents?gallery=studio', {
    claws: [
      {
        name: 'studio',
        label: 'Demo',
        primary: true,
        url: 'https://demo.example.test/',
        status: 'online',
      },
    ],
  })
  await studio.getByRole('button', { name: 'Tune gallery' }).click()
  for (const name of [
    'Crown',
    'Primary label',
    'Corner trace',
    'Angled tab',
    'Diagonal ribbon',
    'Bookmark',
  ]) {
    await studio.getByRole('radio', { name }).click()
    await expect
      .element(studio.getByRole('img', { name: 'Demo is your primary agent' }))
      .toHaveAttribute('data-marker', name)
  }
})
