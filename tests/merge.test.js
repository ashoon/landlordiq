import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { freshApp } from './helpers.js'

let mergeData, stable

beforeEach(async () => {
  const app = await freshApp()
  mergeData = app.merge.mergeData
  stable = app.merge.stable
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const exp = (id, amount, extra = {}) => ({ id, month: '2026-06', category: 'Plumbing', amount, note: '', ...extra })

describe('stable', () => {
  it('ignores key order', () => {
    expect(stable({ a: 1, b: { c: 2, d: 3 } })).toBe(stable({ b: { d: 3, c: 2 }, a: 1 }))
  })
  it('keeps array order', () => {
    expect(stable([1, 2])).not.toBe(stable([2, 1]))
  })
})

describe('mergeData', () => {
  it('keeps a change made on only one side', () => {
    const base = { expenses: [exp('E1', 100)] }
    const local = { expenses: [exp('E1', 100), exp('E2', 200)] }
    const remote = { expenses: [exp('E1', 100), exp('E3', 300)] }
    const merged = mergeData(base, local, remote)
    expect(merged.expenses.map((e) => e.id).sort()).toEqual(['E1', 'E2', 'E3'])
  })

  it('keeps edits to different fields of the same record', () => {
    const base = { expenses: [exp('E1', 100)] }
    const local = { expenses: [exp('E1', 100, { note: 'mine' })] }
    const remote = { expenses: [exp('E1', 150)] }
    const [merged] = mergeData(base, local, remote).expenses
    expect(merged.note).toBe('mine')
    expect(merged.amount).toBe(150)
  })

  it('lets this device win when both sides changed the same field', () => {
    const base = { expenses: [exp('E1', 100)] }
    const local = { expenses: [exp('E1', 111)] }
    const remote = { expenses: [exp('E1', 222)] }
    expect(mergeData(base, local, remote).expenses[0].amount).toBe(111)
  })

  it('keeps a deletion made on one side when the other did not touch the record', () => {
    const base = { expenses: [exp('E1', 100), exp('E2', 200)] }
    const local = { expenses: [exp('E1', 100), exp('E2', 200)] }
    const remote = { expenses: [exp('E1', 100)] }
    expect(mergeData(base, local, remote).expenses.map((e) => e.id)).toEqual(['E1'])
  })

  it('lets an edit beat a deletion made on the other side', () => {
    const base = { expenses: [exp('E1', 100)] }
    const edited = { expenses: [exp('E1', 999)] }
    const deleted = { expenses: [] }
    expect(mergeData(base, edited, deleted).expenses[0].amount).toBe(999)
    expect(mergeData(base, deleted, edited).expenses[0].amount).toBe(999)
  })

  it('takes the union when there is no base', () => {
    const local = { expenses: [exp('E1', 100)] }
    const remote = { expenses: [exp('E2', 200)] }
    expect(mergeData(null, local, remote).expenses.map((e) => e.id).sort()).toEqual(['E1', 'E2'])
  })

  it('merges payments by key so two devices can mark different units paid', () => {
    const base = { payments: {} }
    const local = { payments: { '2026-06:T01': { paid: true, paidDate: '2026-06-10' } } }
    const remote = { payments: { '2026-06:T02': { paid: true, paidDate: '2026-06-11' } } }
    expect(Object.keys(mergeData(base, local, remote).payments).sort()).toEqual(['2026-06:T01', '2026-06:T02'])
  })

  it('merges loans by id', () => {
    const loan = (id, name) => ({ id, borrowerName: name, principalAmount: 1, monthlyAmount: 0, status: 'active' })
    const merged = mergeData({ loans: [] }, { loans: [loan('L1', 'A')] }, { loans: [loan('L2', 'B')] })
    expect(merged.loans.map((l) => l.id).sort()).toEqual(['L1', 'L2'])
  })

  it('uses the earliest tracking start from either side', () => {
    const local = { settings: { trackingStart: '2026-03' } }
    const remote = { settings: { trackingStart: '2026-01' } }
    expect(mergeData({}, local, remote).settings.trackingStart).toBe('2026-01')
  })

  it('returns every data set even when inputs are partial', () => {
    const merged = mergeData(null, {}, {})
    expect(Object.keys(merged).sort()).toEqual(
      ['expenses', 'loans', 'payments', 'settings', 'taxes', 'tenancies', 'units'].sort(),
    )
  })
})
