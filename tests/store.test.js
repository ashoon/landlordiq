import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { freshApp } from './helpers.js'

let store

beforeEach(async () => {
  store = (await freshApp()).store
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('store', () => {
  it('returns empty sets before anything is saved', () => {
    expect(store.getData('payments')).toEqual({})
    expect(store.getData('expenses')).toEqual([])
    expect(store.getData('loans')).toEqual([])
  })

  it('returns copies, so callers can mutate before saving', () => {
    store.setData('payments', { a: 1 })
    const copy = store.getData('payments')
    copy.a = 2
    expect(store.getData('payments')).toEqual({ a: 1 })
  })

  it('exports and imports every set', () => {
    store.setData('expenses', [{ id: 'E1', amount: 5 }])
    const exported = store.exportAll()
    expect(exported.expenses).toHaveLength(1)
    store.setData('expenses', [])
    store.importAll(exported)
    expect(store.getData('expenses')).toHaveLength(1)
  })

  it('rejects a bad file without changing anything', () => {
    store.setData('expenses', [{ id: 'E1' }])
    expect(() => store.importAll({ expenses: [], payments: [] })).toThrow(/payments/)
    expect(() => store.importAll(null)).toThrow()
    expect(store.getData('expenses')).toHaveLength(1)
  })

  it('tells listeners whether a change is local or remote', () => {
    const seen = []
    store.subscribe((source) => seen.push(source))
    store.setData('expenses', [])
    store.importAll({})
    expect(seen).toEqual(['local', 'remote'])
  })

  it('ignores settings when deciding if the store is empty', () => {
    store.setData('settings', { trackingStart: '2026-06' })
    expect(store.isEmpty()).toBe(true)
    store.setData('loans', [{ id: 'L1' }])
    expect(store.isEmpty()).toBe(false)
  })

  it('keeps a local safety copy of the data', () => {
    store.setData('expenses', [{ id: 'E1' }])
    store.saveLocalBackup()
    const saved = JSON.parse(localStorage.getItem('landlordiq_local_backup'))
    expect(saved.data.expenses).toHaveLength(1)
  })
})
