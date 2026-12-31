import { useEffect, useRef, useState } from 'react'

// A one-time code as boxes (Stripe, Vercel, Linear), split in two halves.
//
// The field itself is one plain, uncontrolled input with autocomplete
// one-time-code, laid over the boxes with transparent text. Password managers
// (Bitwarden, 1Password) and phone autofill write the code into its value and
// send input events. A React-controlled field (input-otp) dropped a value
// written that way, so Bitwarden's fill did nothing (24 Nov 2026).
// Here React never owns the value: it only reads it to draw the boxes, so
// what a password manager writes stays and the form sends it. The boxes are
// drawn only (aria-hidden); screen readers see the one labelled field.
//
// With `submitWhenFull`, the form sends itself when the code is complete, as
// Google, Microsoft and GitHub do; the button stays for people who type and
// then look.
export function CodeField({
  id,
  name,
  label,
  length = 6,
  invalid = false,
  describedBy,
  submitWhenFull = false,
}: {
  id: string
  name: string
  label: string
  length?: number
  invalid?: boolean
  describedBy?: string
  submitWhenFull?: boolean
}) {
  const ref = useRef<HTMLInputElement>(null)
  const [digits, setDigits] = useState('')
  const [focused, setFocused] = useState(false)
  const half = Math.ceil(length / 2)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    // `input` and `change` can both arrive for one fill: send the form once.
    let sent = false
    function sync() {
      if (!el) return
      // Keep digits only, so a pasted "123 456" or "123-456" still works.
      const clean = el.value.replace(/\D/g, '').slice(0, length)
      if (clean !== el.value) el.value = clean
      setDigits(clean)
      if (clean.length !== length) sent = false
      if (!submitWhenFull || sent || clean.length !== length) return
      const form = el.form
      if (form?.checkValidity()) {
        sent = true
        form.requestSubmit()
      }
    }
    // Native listeners: a password manager may send only `change`, and a
    // value the browser restored is there before any event.
    el.addEventListener('input', sync)
    el.addEventListener('change', sync)
    setDigits(el.value.replace(/\D/g, '').slice(0, length))
    setFocused(document.activeElement === el)
    return () => {
      el.removeEventListener('input', sync)
      el.removeEventListener('change', sync)
    }
  }, [length, submitWhenFull])

  const active = focused ? Math.min(digits.length, length - 1) : -1
  const slots = Array.from({ length }, (_, i) => ({
    char: digits[i] ?? '',
    isActive: i === active,
    caret: i === active && digits.length < length,
  }))

  return (
    <div className='flex flex-col gap-1.5'>
      <label htmlFor={id} className='text-sm font-medium'>
        {label}
      </label>
      <div className='relative'>
        <div
          aria-hidden
          className='pointer-events-none flex items-center justify-between gap-2'
        >
          <Group slots={slots.slice(0, half)} invalid={invalid} />
          <span className='h-px w-3 shrink-0 bg-border' />
          <Group slots={slots.slice(half)} invalid={invalid} />
        </div>
        <input
          ref={ref}
          id={id}
          name={name}
          type='text'
          inputMode='numeric'
          autoComplete='one-time-code'
          pattern={`\\d{${length}}`}
          maxLength={length + 2}
          autoFocus
          required
          spellCheck={false}
          aria-invalid={invalid}
          aria-describedby={describedBy}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          className='absolute inset-0 h-full w-full cursor-text rounded-md border-0 bg-transparent font-mono text-transparent caret-transparent outline-none selection:bg-transparent'
        />
      </div>
    </div>
  )
}

type Slot = { char: string; isActive: boolean; caret: boolean }

function Group({ slots, invalid }: { slots: Slot[]; invalid: boolean }) {
  return (
    <div className='flex flex-1'>
      {slots.map((s, i) => (
        <div
          key={i}
          data-active={s.isActive}
          aria-invalid={invalid}
          className='relative flex h-12 min-w-0 flex-1 items-center justify-center border-y border-r border-input font-mono text-xl shadow-xs transition-[color,box-shadow] first:rounded-l-md first:border-l last:rounded-r-md aria-invalid:border-destructive data-[active=true]:z-10 data-[active=true]:border-ring data-[active=true]:ring-[3px] data-[active=true]:ring-ring/50 dark:bg-input/30'
        >
          {s.char}
          {s.caret && (
            <div className='pointer-events-none absolute inset-0 flex items-center justify-center'>
              <div className='animate-caret-blink h-5 w-px bg-foreground' />
            </div>
          )}
        </div>
      ))}
    </div>
  )
}
