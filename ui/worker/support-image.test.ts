import { it, expect } from 'vitest'
import { decodeImage } from './support-image'

it('leaves room for the rest of the support row after base64 encoding', () => {
  const image = (bytes: number) =>
    'data:image/webp;base64,' + btoa('RIFF0000WEBP'.padEnd(bytes, 'x'))
  const largest = image(1_400_000)
  expect(largest.length).toBeLessThan(1_900_000)
  expect(decodeImage(largest).size).toBe(1_400_000)
  expect(() => decodeImage(image(1_400_001))).toThrow(/1.4 MB/)
})
