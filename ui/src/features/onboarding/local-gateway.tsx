import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Download } from 'lucide-react'
import {
  localGatewayRequest as request,
  localGatewaysPath,
  localGatewaysQuery,
} from '@/lib/local-gateways-api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

const builds = {
  linux: { label: 'Linux', location: 'as the Gateway service user' },
  docker: {
    label: 'Docker',
    location: 'inside the running Gateway container as its service user',
  },
}

export function LocalGateway({
  account,
  accountName,
  name,
  setName,
}: {
  account: string
  accountName: string
  name: string
  setName: (name: string) => void
}) {
  const path = localGatewaysPath(account)
  const client = useQueryClient()
  const navigate = useNavigate()
  const [build, setBuild] = useState<keyof typeof builds>('linux')
  const [pairing, setPairing] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const label = name.trim() || 'Local agent'
  const valid = /^[a-zA-Z0-9][a-zA-Z0-9 ._-]{0,39}$/.test(label)

  async function act(action: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : 'Setup failed. Try again.'
      )
    } finally {
      setBusy(false)
    }
  }
  async function download() {
    const source = await fetch('/arcforge-local-pair.mjs', {
      redirect: 'error',
    })
    if (!source.ok) throw Error('Could not download setup. Try again.')
    const script = await source.text()
    if (
      !script.startsWith('#!/usr/bin/env node') ||
      !script.includes('/* setup arguments */ process.argv.slice(2)')
    )
      throw Error('Setup is unavailable. Try again.')
    const { pairing: id } = await request<{ pairing: string }>(path, 'POST', {})
    const args = JSON.stringify([account, id, label, build])
    const file = new Blob(
      [
        script.replace(
          '/* setup arguments */ process.argv.slice(2)',
          () => args
        ),
      ],
      { type: 'text/javascript' }
    )
    const link = document.createElement('a')
    link.href = URL.createObjectURL(file)
    link.download = 'arcforge-setup.mjs'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 30000)
    setPairing(id)
  }
  async function connect(file: File) {
    if (file.size > 2048)
      throw Error('Choose the confirmation file from this setup.')
    let proof
    try {
      proof = JSON.parse(await file.text())
    } catch {
      throw Error('Choose the JSON confirmation file created by setup.')
    }
    if (
      proof?.name !== label ||
      proof.version !== 1 ||
      typeof proof.key !== 'string' ||
      !/^[A-Za-z0-9_-]{43}$/.test(proof.key) ||
      typeof proof.signature !== 'string' ||
      !/^[A-Za-z0-9_-]{86}$/.test(proof.signature)
    )
      throw Error('Choose the confirmation file for ' + label + '.')
    await request(path + '/' + pairing, 'PUT', {
      version: 1,
      name: label,
      key: proof.key,
      signature: proof.signature,
    })
    await client.invalidateQueries({
      queryKey: localGatewaysQuery(account).queryKey,
    })
    await navigate({ to: '/agents', search: { account } })
  }
  return (
    <section
      aria-label={'Local Gateways for ' + accountName}
      className='grid max-w-2xl gap-4'
    >
      <Label htmlFor='local-name'>Agent name</Label>
      <Input
        id='local-name'
        maxLength={40}
        placeholder='Local agent'
        value={name}
        disabled={busy}
        onChange={(e) => {
          setPairing('')
          setName(e.target.value)
        }}
      />
      {!valid && (
        <p>
          Start with a letter or number. Use English letters, numbers, spaces,
          dots, underscores or hyphens.
        </p>
      )}
      <fieldset disabled={busy} className='flex gap-4'>
        <legend className='mb-2 text-sm font-medium'>Gateway build</legend>
        {(['linux', 'docker'] as const).map((kind) => (
          <Label key={kind}>
            <input
              type='radio'
              name='build'
              checked={build === kind}
              onChange={() => {
                setPairing('')
                setBuild(kind)
              }}
            />
            {builds[kind].label}
          </Label>
        ))}
      </fieldset>
      <div className='space-y-2 text-sm text-muted-foreground'>
        <p>
          Requires Node.js and a running OpenClaw Gateway that passes its
          connection check.{' '}
          {build === 'docker' &&
            'Keep the service user’s home on a dedicated persistent volume.'}
        </p>
        <p>
          Setup checks the Gateway and saves a private key in ~/.arcforge-local.
          Only the signed confirmation goes to {accountName}. Remote access
          requires a separate grant.
        </p>
        <details>
          <summary className='cursor-pointer'>
            Resources, updates and recovery
          </summary>
          <p>
            CPU and memory minimums are unverified. For a dedicated Linux guest,
            start with 2 vCPU, 8 GiB RAM, 120 GB for the system and 100 GB for
            work. Allow room for a restore.
          </p>
          <p>
            You manage updates and backups. Keep the previous release and test
            restoring a private copy before updating. Connecting leaves
            services, files and backup schedules in place.
          </p>
        </details>
      </div>
      <Button disabled={busy || !valid} onClick={() => void act(download)}>
        <Download />
        {pairing ? 'Download fresh setup' : 'Download setup'}
      </Button>
      {pairing && (
        <>
          <p className='text-sm'>
            Run <code>node arcforge-setup.mjs</code> {builds[build].location} in
            a writable folder. Within five minutes, select the confirmation file
            it creates to connect {label}.
          </p>
          <Label htmlFor='confirmation'>Connect with confirmation file</Label>
          <Input
            key={pairing}
            type='file'
            id='confirmation'
            accept='.json'
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (file) void act(() => connect(file))
            }}
          />
        </>
      )}
      {error && (
        <p role='alert' className='text-sm text-destructive'>
          {error}
        </p>
      )}
    </section>
  )
}
