// Nearest-example classifier for the console and offline preview. The examples
// define the complete output vocabulary. No customer text leaves this function.
const examples: Record<string, string[]> = {
  'Agent update': ['update agent', 'upgrade agent', 'update failed', 'update'],
  'Agent offline': [
    'agent offline',
    'offline',
    'agent down',
    'disconnected agent',
  ],
  'Agent replies': [
    'agent stopped responding',
    'no replies',
    'agent not answering',
    'missing messages',
    'agent not working',
    'agent slow',
  ],
  'Agent setup': ['create agent', 'set up agent', 'install agent'],
  'Connecting a laptop': ['connect laptop', 'pair laptop', 'laptop'],
  'Device pairing': [
    'pair device',
    'connect computer',
    'pair code',
    'connect phone',
    'device disconnected',
  ],
  'Connection issue': [
    'connection failed',
    'connection timeout',
    'cannot connect',
  ],
  'Backup recovery': ['restore backup', 'recover backup', 'lost backup'],
  Backups: ['backup failed', 'backup missing', 'backup'],
  'Invoice question': ['invoice', 'missing invoice', 'copy invoice'],
  'Duplicate charge': ['charged twice', 'double charged', 'duplicate charge'],
  'Payment issue': ['payment failed', 'payment', 'card declined', 'charged'],
  'Credit balance': ['credits', 'credit balance', 'add credits'],
  'Sign-in issue': [
    'login',
    'sign in',
    'log in',
    'password reset',
    'verification code',
  ],
  'Account access': [
    'account access',
    'locked out',
    'invite member',
    'permissions',
  ],
  'Plugin setup': ['plugin', 'install plugin'],
  'Skill setup': ['skill', 'install skill'],
}

const samples = Object.entries(examples).flatMap(([title, phrases]) =>
  phrases.map((phrase) => ({ title, words: phrase.split(' ') }))
)
const vocabulary = new Set(samples.flatMap((sample) => sample.words))

export function localTitle(body: string) {
  const words = new Set(
    body
      .slice(0, 240)
      .toLowerCase()
      .split(/\s+/)
      .map((w) =>
        w.replace(/[.,!?]$/, '').replace(
          /^(connecting|pairing|updating|upgrading|backups|invoices|agents|plugins|skills)$/,
          (v) =>
            ({
              connecting: 'connect',
              pairing: 'pair',
              updating: 'update',
              upgrading: 'upgrade',
            })[v] ?? v.slice(0, -1)
        )
      )
      .filter((word) => vocabulary.has(word))
  )
  let best = 0
  let title = 'Support request'
  for (const sample of samples) {
    const shared = sample.words.filter((word) => words.has(word)).length
    if (shared < Math.min(2, sample.words.length)) continue
    const score = shared / Math.sqrt(sample.words.length * words.size)
    if (score > best) {
      best = score
      title = sample.title
    }
  }
  return title
}
