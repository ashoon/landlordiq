import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { freshApp, seedUnits, unit } from './helpers.js'

// "Today" is Monday 15 June 2026 (see helpers.js). Months judged: Jan..Jun 2026 once tracking starts in January.
let app

beforeEach(async () => {
  app = await freshApp()
  app.store.setData('settings', { trackingStart: '2026-01' })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const pay = (id, month, date) => {
  app.tenants.setPaymentStatus(id, true, month)
  app.tenants.setPaidDate(id, date, month)
}
const entry = (id = 'T01') => app.insights.getTenantInsights('2026-06').find((e) => e.unitId === id)

describe('rules', () => {
  it('uses 7 grace days, a 6 month window and a threshold of 2', () => {
    expect(app.insights.GRACE_DAYS).toBe(7)
    expect(app.insights.WINDOW_MONTHS).toBe(6)
    expect(app.insights.FLAG_THRESHOLD).toBe(2)
  })
})

describe('late months', () => {
  beforeEach(() => seedUnits(app.store, [unit('T01', { dueDay: 5 })]))

  it('counts a payment exactly 7 days after the due date as on time, 8 days as late', () => {
    app.store.setData('settings', { trackingStart: '2026-04' })
    pay('T01', '2026-04', '2026-04-12') // 7 days
    pay('T01', '2026-05', '2026-05-13') // 8 days
    // June (due the 5th, today the 15th) is unpaid and past its grace period, so it is late too
    expect(entry()).toMatchObject({ judged: 3, onTimeMonths: 1, lateMonths: 2, avgDaysLate: 8, worstMonth: '2026-05' })
  })

  it('counts a past month nobody marked paid as late', () => {
    // January to June are all past their due date + 7 days (June is due the 5th, today is the 15th)
    expect(entry()).toMatchObject({ judged: 6, lateMonths: 6, avgDaysLate: null })
  })

  it('marking a later month paid settles earlier months with today as the paid date, which counts as late', () => {
    pay('T01', '2026-03', '2026-03-04')
    expect(entry().lateMonths).toBeGreaterThanOrEqual(2) // January and February were settled on 15 June
  })

  it('flags a tenant with two late months', () => {
    expect(entry()).toMatchObject({ paysLate: true })
  })

  it('does not flag a tenant who always pays on time', () => {
    for (const m of ['01', '02', '03', '04', '05', '06']) pay('T01', `2026-${m}`, `2026-${m}-04`)
    expect(entry()).toMatchObject({ judged: 6, lateMonths: 0, onTimeMonths: 6, paysLate: false, paysInParts: false })
  })

  it('does not judge a month that is still open', () => {
    app.store.setData('settings', { trackingStart: '2026-06' })
    seedUnits(app.store, [unit('T01', { dueDay: 12 })]) // due the 12th, today is the 15th: inside the grace period
    expect(entry()).toMatchObject({ judged: 0, lateMonths: 0, paysLate: false })
  })

  it('respects a due date edited for one month', () => {
    for (const m of ['01', '02', '03', '04', '05']) pay('T01', `2026-${m}`, `2026-${m}-04`)
    pay('T01', '2026-06', '2026-06-20')
    app.tenants.setDueDate('T01', '2026-06-14', '2026-06') // paid 6 days after the moved due date
    expect(entry().lateMonths).toBe(0)
  })

  it('never looks before the tracking start', () => {
    app.store.setData('settings', { trackingStart: '2026-05' })
    expect(entry().judged).toBe(2)
  })
})

describe('part-payment months', () => {
  beforeEach(() => {
    seedUnits(app.store, [unit('T01', { dueDay: 5 })])
    // Payments go to the oldest unpaid month first, so start tracking where the test starts paying
    app.store.setData('settings', { trackingStart: '2026-04' })
  })

  it('does not count paying in full in one go', () => {
    pay('T01', '2026-05', '2026-05-05')
    expect(entry().partMonths).toBe(0)
  })

  it('does not count a single payment of the whole rent', () => {
    app.tenants.recordPartialPayment('T01', 500000, '2026-05', '2026-05-05')
    expect(entry().partMonths).toBe(0)
  })

  it('counts a part payment followed by the rest, and flags two such months', () => {
    for (const m of ['04', '05']) {
      app.tenants.recordPartialPayment('T01', 200000, `2026-${m}`, `2026-${m}-04`)
      app.tenants.recordPartialPayment('T01', 300000, `2026-${m}`, `2026-${m}-06`)
    }
    expect(entry()).toMatchObject({ partMonths: 2, paysInParts: true })
  })

  it('treats rent completed in parts within the grace period as on time', () => {
    app.store.setData('settings', { trackingStart: '2026-05' })
    app.tenants.recordPartialPayment('T01', 200000, '2026-05', '2026-05-04')
    app.tenants.recordPartialPayment('T01', 300000, '2026-05', '2026-05-09')
    // May: two payments, completed 4 days after the due date. June is unpaid and late.
    expect(entry()).toMatchObject({ partMonths: 1, onTimeMonths: 1, lateMonths: 1 })
  })

  it('counts a month with one payment and a balance still open', () => {
    app.store.setData('settings', { trackingStart: '2026-05' })
    app.tenants.recordPartialPayment('T01', 200000, '2026-05', '2026-05-04')
    expect(entry().partMonths).toBe(1)
    expect(entry().lateMonths).toBeGreaterThanOrEqual(1)
  })
})

describe('waived and replaced', () => {
  it('ignores waived months', () => {
    seedUnits(app.store, [unit('T01', { dueDay: 5 })])
    app.store.setData('settings', { trackingStart: '2026-05' })
    app.tenants.recordPartialPayment('T01', 100000, '2026-05', '2026-05-04')
    app.tenants.waiveBalance('T01', '2026-05')
    expect(entry().judged).toBe(1) // only June
  })

  it('gives a replacement tenant their own entry with only their own months', () => {
    seedUnits(app.store, [unit('T01', { dueDay: 5 })])
    app.tenants.moveOutUnit('T01', '2026-04-01')
    app.tenants.moveInUnit('T01', { tenantName: 'New', rentAmount: 500000, dueDay: 5, date: '2026-04-01' })
    const entries = app.insights.getTenantInsights('2026-06').filter((e) => e.unitId === 'T01')
    expect(entries).toHaveLength(2)
    const newcomer = entries.find((e) => e.tenantName === 'New')
    expect(newcomer.judged).toBe(3) // April, May, June
    const former = entries.find((e) => e.tenantName === 'Tenant T01')
    expect(former.judged).toBe(3) // January, February, March
  })

  it('skips vacant units', () => {
    seedUnits(app.store, [unit('T01', { dueDay: 5 })])
    app.tenants.moveOutUnit('T01', '2026-01-01')
    expect(app.insights.getTenantInsights('2026-06')).toEqual([])
  })
})

describe('ordering and lookup', () => {
  it('lists flagged tenants first and offers a lookup by tenant key', () => {
    seedUnits(app.store, [unit('A', { dueDay: 5, address: 'A' }), unit('B', { dueDay: 5, address: 'B' })])
    for (const m of ['01', '02', '03', '04', '05', '06']) pay('A', `2026-${m}`, `2026-${m}-04`)
    const list = app.insights.getTenantInsights('2026-06')
    expect(list.map((e) => e.unitId)).toEqual(['B', 'A'])
    expect(app.insights.isFlagged(list[0])).toBe(true)
    expect(app.insights.isFlagged(list[1])).toBe(false)
    expect(app.insights.getTenantInsightMap('2026-06').get('B')).toEqual(list[0])
  })

  it('changes no statuses, totals or order', () => {
    seedUnits(app.store, [unit('A', { dueDay: 5 }), unit('B', { dueDay: 28 })])
    const before = JSON.stringify([app.tenants.getAllTenants('2026-06'), app.tenants.getSummaryStats('2026-06')])
    app.insights.getTenantInsights('2026-06')
    expect(JSON.stringify([app.tenants.getAllTenants('2026-06'), app.tenants.getSummaryStats('2026-06')])).toBe(before)
  })
})
