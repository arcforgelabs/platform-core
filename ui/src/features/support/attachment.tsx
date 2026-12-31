import { useRef, useState } from 'react'
import { Paperclip, FileText, X } from 'lucide-react'
import { Button } from '@/components/ui/button'

export const fileSize = (bytes: number) =>
  bytes < 1_000_000
    ? `${Math.max(1, Math.round(bytes / 1000))} KB`
    : `${(bytes / 1_000_000).toFixed(1).replace('.0', '')} MB`

export function useAttachment(pending: boolean, fileMax?: number) {
  const picker = useRef<HTMLInputElement>(null)
  const [image, setImage] = useState<string>()
  const [file, setFile] = useState<File>()
  const [reading, setReading] = useState(false)
  const [error, setError] = useState('')
  function attach(file: File) {
    if (reading || pending) return
    setError('')
    // The Worker checks the contents. This only catches a wrong pick early.
    if (fileMax && !file.type.startsWith('image/')) {
      if (
        !/\.(pdf|txt|log)$/i.test(file.name) ||
        !file.size ||
        file.size > fileMax
      ) {
        setError(
          `Choose a PDF or plain text file up to ${fileSize(fileMax)}, or an image.`
        )
        return
      }
      setImage(undefined)
      setFile(file)
      return
    }
    if (
      !['image/jpeg', 'image/png', 'image/webp'].includes(file.type) ||
      file.size > 1_400_000
    ) {
      setError('Choose a PNG, JPEG or WebP image up to 1.4 MB.')
      return
    }
    setReading(true)
    const reader = new FileReader()
    reader.onloadend = () => {
      setReading(false)
      if (typeof reader.result === 'string') {
        setFile(undefined)
        setImage(reader.result)
      } else setError('Could not read this image.')
    }
    reader.readAsDataURL(file)
  }

  const preview = (
    <>
      {' '}
      {image && (
        <div className='relative w-fit'>
          <img
            className='size-20 rounded-xl object-cover'
            alt='Image preview'
            src={image}
          />
          <Button
            type='button'
            aria-label='Remove image'
            variant='secondary'
            size='icon'
            className='absolute -end-1 -top-1 size-6 rounded-full'
            disabled={pending || reading}
            onClick={() => {
              setImage(undefined)
              setError('')
            }}
          >
            <X />
          </Button>
        </div>
      )}
      {file && (
        <div className='flex w-fit max-w-full items-center gap-2 rounded-xl border px-3 py-1 text-sm'>
          <FileText
            aria-hidden='true'
            className='size-4 shrink-0 text-muted-foreground'
          />
          <span className='min-w-0 truncate'>{file.name}</span>
          <span className='shrink-0 text-xs text-muted-foreground'>
            {fileSize(file.size)}
          </span>
          <Button
            type='button'
            aria-label='Remove file'
            variant='ghost'
            size='icon'
            className='size-7 shrink-0 rounded-full'
            disabled={pending}
            onClick={() => {
              setFile(undefined)
              setError('')
            }}
          >
            <X />
          </Button>
        </div>
      )}
      {error && (
        <p role='alert' className='text-sm text-destructive'>
          {error}
        </p>
      )}
    </>
  )
  const pickerButton = (
    <>
      <input
        hidden
        ref={picker}
        type='file'
        accept={
          'image/png,image/jpeg,image/webp' + (fileMax ? ',.pdf,.txt,.log' : '')
        }
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) attach(file)
        }}
      />
      <Button
        type='button'
        variant='ghost'
        size='icon'
        aria-label={fileMax ? 'Attach file' : 'Attach image'}
        title={fileMax ? 'Attach file' : 'Attach image'}
        className='size-9 rounded-full text-muted-foreground'
        disabled={pending || reading}
        onClick={() => picker.current?.click()}
      >
        <Paperclip />
      </Button>
    </>
  )
  return {
    image,
    file,
    reading,
    attach,
    preview,
    pickerButton,
    clearAttachment: () => {
      setImage(undefined)
      setFile(undefined)
      setError('')
    },
  }
}
