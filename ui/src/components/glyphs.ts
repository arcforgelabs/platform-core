// Pixel glyphs for PixelGlyph (pixel-glyph.tsx). Each copies its rail or
// menu icon (lucide) on a small grid. '#' is full, '+' is dim and lights
// on hover.
export const GLYPHS = {
  // Usage: the bar chart; the bars light on hover.
  usage: [
    '#.........',
    '#.......++',
    '#.......++',
    '#....++.++',
    '#....++.++',
    '#.++.++.++',
    '#.++.++.++',
    '#.++.++.++',
    '#.........',
    '##########',
  ],
  // Activity: a pulse line.
  activity: [
    '..........',
    '....#.....',
    '....#.....',
    '...#.#....',
    '###..#..##',
    '.....#.#..',
    '......#...',
    '......#...',
    '..........',
  ],
  // Support: the life ring; its four dim bands light on hover.
  support: [
    '....####....',
    '..++####++..',
    '.+++####+++.',
    '.++......++.',
    '###......###',
    '###......###',
    '###......###',
    '###......###',
    '.++......++.',
    '.+++####+++.',
    '..++####++..',
    '....####....',
  ],
  // Invite: a person and a plus.
  invite: [
    '.###.....',
    '.###.....',
    '.###...#.',
    '......###',
    '#####..#.',
    '#####....',
  ],
  // Requests: a speech bubble.
  requests: ['#######', '#.....#', '#.+.+.#', '#.....#', '###.###', '..#....'],
} as const
