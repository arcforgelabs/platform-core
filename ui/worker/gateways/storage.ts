// Trusted system transaction only. The caller owns serializable isolation
// and must roll back on any error. No user-scoped connection may read jobs.
type Statements = {
  read(sql: string, values: string[]): Promise<{ payload: string } | null>
  write(sql: string, values: string[]): Promise<void>
}

export function gatewayRecords(accountId: string, db: Statements) {
  function scope(key: string) {
    const parts = JSON.parse(key)
    if (!Array.isArray(parts) || !accountId || parts[1] !== accountId)
      throw new Error('denied')
    return [accountId, key]
  }
  return {
    async get<T>(key: string): Promise<T | undefined> {
      const row = await db.read(
        'SELECT payload FROM gateway_operations WHERE account_id = ? AND operation_key = ?',
        scope(key)
      )
      return row ? (JSON.parse(row.payload) as T) : undefined
    },
    async put<T>(key: string, value: T) {
      await db.write(
        'INSERT INTO gateway_operations (account_id, operation_key, payload) VALUES (?, ?, ?) ON CONFLICT (account_id, operation_key) DO UPDATE SET payload = excluded.payload',
        [...scope(key), JSON.stringify(value)]
      )
    },
  }
}
