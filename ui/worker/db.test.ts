import { describe, expect, it } from 'vitest'
import { pgDatabase, readsOnly, toPostgres } from './db'

describe('toPostgres', () => {
  it('numbers bare placeholders in order', () => {
    expect(toPostgres('SELECT * FROM t WHERE a = ? AND b = ?')).toBe(
      'SELECT * FROM t WHERE a = $1 AND b = $2'
    )
  })
  it('keeps numbered placeholders', () => {
    expect(toPostgres('UPDATE t SET a = ?2 WHERE id = ?1 AND b = ?2')).toBe(
      'UPDATE t SET a = $2 WHERE id = $1 AND b = $2'
    )
  })
  it('leaves quotes and comments alone', () => {
    expect(toPostgres("SELECT '?' AS q -- why?\n, ? AS v")).toBe(
      "SELECT '?' AS q -- why?\n, $1 AS v"
    )
  })
  it('leaves block comments alone', () => {
    expect(toPostgres('SELECT /* a ? b */ ?')).toBe('SELECT /* a ? b */ $1')
  })
  it('refuses mixed placeholders', () => {
    expect(() => toPostgres('SELECT ?1, ?')).toThrow(/mixes/)
  })
})

describe('pgDatabase', () => {
  const pool = { transaction: () => Promise.reject(new Error('unused')) }
  it('refuses an account scope with a bad id', () => {
    expect(() =>
      pgDatabase(pool, { role: 'app', account: "x' OR 1=1", boxes: [] })
    ).toThrow()
    expect(() =>
      pgDatabase(pool, { role: 'app', account: 'abc123', boxes: ['b,c'] })
    ).toThrow()
  })
})

describe('readsOnly (the cutover write freeze)', () => {
  it('lets reads through and stops every write', () => {
    for (const sql of [
      'SELECT 1',
      '  select * from t',
      '-- note\nSELECT 1',
      'WITH x AS (SELECT 1) SELECT * FROM x',
      'PRAGMA table_info(t)',
    ])
      expect(readsOnly(sql), sql).toBe(true)
    for (const sql of [
      'INSERT INTO t VALUES (1)',
      'UPDATE t SET a = 1',
      'DELETE FROM t',
      'REPLACE INTO t VALUES (1)',
      'WITH x AS (SELECT 1) INSERT INTO t SELECT * FROM x',
      '/* SELECT */ DELETE FROM t',
      'CREATE TABLE t (a int)',
    ])
      expect(readsOnly(sql), sql).toBe(false)
  })
})
