import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { freshApp, seedUnits, unit } from './helpers.js'

// "Today" is Monday 15 June 2026 (see helpers.js)
const MONTH = '2026-06'
let app

beforeEach(async () => {
  app = await freshApp()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const row = (id, month = MONTH) => app.tenants.getAllTenants(month).find((r) => r.id === id)

describe('status', () => {
  it('is overdue after the due date, due soon within 3 weekdays, otherwise upcoming', () => {
    const { getStatusForTenant } = app.tenants
    expect(getStatusForTenant({ paidCurrentMonth: false, dueDate: '2026-06-14' })).toBe('overdue')
    expect(getStatusForTenant({ paidCurrentMonth: false, dueDate: '2026-06-15' })).toBe('due-soon')
    expect(getStatusForTenant({ paidCurrentMonth: false, dueDate: '2026-06-18' })).toBe('due-soon')
    expect(getStatusForTenant({ paidCurrentMonth: false, dueDate: '2026-06-19' })).toBe('upcoming')
  })

  it('is paid when paid, but overdue when earlier months are still owed', () => {
    const { getStatusForTenant } = app.tenants
    expect(getStatusForTenant({ paidCurrentMonth: true, dueDate: '2026-06-01' })).toBe('paid')
    expect(getStatusForTenant({ paidCurrentMonth: true, dueDate: '2026-06-30', priorArrears: 1 })).toBe('overdue')
  })

  it('widens the due-soon window to 4 days on a weekend', () => {
    expect(app.tenants.getDueSoonWindowDays(new Date(2026, 5, 13))).toBe(4) // Saturday
    expect(app.tenants.getDueSoonWindowDays(new Date(2026, 5, 15))).toBe(3) // Monday
  })

  it('follows a promised balance date while it lies ahead, never the real due date', () => {
    const { getStatusForTenant } = app.tenants
    const t = { paidCurrentMonth: false, dueDate: '2026-06-10', balanceDueDate: '2026-06-30' }
    expect(getStatusForTenant(t)).toBe('upcoming')
    expect(getStatusForTenant({ ...t, balanceDueDate: '2026-06-12' })).toBe('overdue')
  })
})

describe('due dates', () => {
  it('clamps the due day to the length of the month', () => {
    seedUnits(app.store, [unit('T01', { dueDay: 31 }), unit('T02', { dueDay: 15 })])
    expect(row('T01', '2026-02').dueDate).toBe('2026-02-28')
    expect(row('T01', '2026-04').dueDate).toBe('2026-04-30')
    expect(row('T02', '2026-02').dueDate).toBe('2026-02-15')
  })

  it('lets one month have its own due date, and removes it when set back', () => {
    seedUnits(app.store, [unit('T01')])
    app.tenants.setDueDate('T01', '2026-06-25', MONTH)
    expect(row('T01').dueDate).toBe('2026-06-25')
    app.tenants.setDueDate('T01', '2026-06-20', MONTH)
    expect(row('T01').dueDate).toBe('2026-06-20')
    expect(app.store.getData('payments')['2026-06:T01']).toEqual({ paid: false, paidDate: null })
  })
})

describe('marking paid', () => {
  beforeEach(() => seedUnits(app.store, [unit('T01')]))

  it('is unpaid until marked, then stores today as the paid date', () => {
    expect(row('T01').paidCurrentMonth).toBe(false)
    app.tenants.setPaymentStatus('T01', true, MONTH)
    expect(row('T01')).toMatchObject({ paidCurrentMonth: true, paidDate: '2026-06-15', balance: 0, status: 'paid' })
  })

  it('clears the paid date and part payments when marked unpaid', () => {
    app.tenants.recordPartialPayment('T01', 100000, MONTH)
    app.tenants.setPaymentStatus('T01', true, MONTH)
    app.tenants.setPaymentStatus('T01', false, MONTH)
    expect(row('T01')).toMatchObject({ paidCurrentMonth: false, paidDate: null, amountPaid: 0 })
  })

  it('marking this month paid also settles earlier unpaid months, dated today', () => {
    app.store.setData('settings', { trackingStart: '2026-04' })
    expect(row('T01').priorArrears).toBe(1000000)
    app.tenants.setPaymentStatus('T01', true, MONTH)
    expect(row('T01').priorArrears).toBe(0)
    expect(row('T01', '2026-04')).toMatchObject({ paidCurrentMonth: true, paidDate: '2026-06-15' })
  })
})

describe('part payments', () => {
  beforeEach(() => seedUnits(app.store, [unit('T01')]))

  it('keeps the unit unpaid, counts the money and shows the balance', () => {
    app.tenants.recordPartialPayment('T01', 200000, MONTH)
    expect(row('T01')).toMatchObject({ paidCurrentMonth: false, amountPaid: 200000, balance: 300000 })
    expect(row('T01').paymentLog).toHaveLength(1)
  })

  it('completes the month, dated with the last payment, when the parts add up', () => {
    app.tenants.recordPartialPayment('T01', 200000, MONTH, '2026-06-10')
    app.tenants.recordPartialPayment('T01', 300000, MONTH, '2026-06-14')
    expect(row('T01')).toMatchObject({ paidCurrentMonth: true, paidDate: '2026-06-14', balance: 0 })
    expect(row('T01').paymentLog).toHaveLength(2)
  })

  it('trims an overpayment to the balance', () => {
    app.tenants.recordPartialPayment('T01', 900000, MONTH)
    expect(row('T01')).toMatchObject({ paidCurrentMonth: true, amountPaid: 500000, balance: 0 })
  })

  it('rejects bad input', () => {
    expect(app.tenants.recordPartialPayment('T01', -5, MONTH)).toBeNull()
    expect(app.tenants.recordPartialPayment('T01', 1000, MONTH, 'nope')).toBeNull()
    expect(app.tenants.recordPartialPayment('missing', 1000, MONTH)).toBeNull()
  })

  it('stores the promised balance date and shows it only while part-paid', () => {
    app.tenants.recordPartialPayment('T01', 100000, MONTH, '2026-06-15', '2026-06-30')
    expect(row('T01').balanceDueDate).toBe('2026-06-30')
    app.tenants.setPaymentStatus('T01', true, MONTH)
    expect(row('T01').balanceDueDate).toBeNull()
  })

  it('covers days in proportion to what was paid, never rounding up', () => {
    expect(app.tenants.daysCoveredBy(250000, 500000)).toBe(15)
    expect(app.tenants.daysCoveredBy(249999, 500000)).toBe(14)
    expect(app.tenants.daysCoveredBy(900000, 500000)).toBe(30)
    expect(app.tenants.daysCoveredBy(0, 500000)).toBe(0)
  })

  it('previews a payment', () => {
    expect(app.tenants.describePayment(500000, 100000, 150000)).toMatchObject({
      totalPaid: 250000,
      balance: 250000,
      days: 15,
      complete: false,
    })
    expect(app.tenants.describePayment(500000, 0, 0)).toBeNull()
  })
})

describe('earlier months', () => {
  beforeEach(() => {
    seedUnits(app.store, [unit('T01', { dueDay: 5 })])
    app.store.setData('settings', { trackingStart: '2026-04' })
  })

  it('counts unpaid earlier months as arrears and makes the unit overdue', () => {
    expect(row('T01')).toMatchObject({ priorArrears: 1000000, status: 'overdue' })
    expect(row('T01').priorUnpaidMonths.map((m) => m.month)).toEqual(['2026-04', '2026-05'])
  })

  it('applies a payment to the oldest unpaid month first', () => {
    app.tenants.recordPartialPayment('T01', 500000, MONTH)
    expect(row('T01', '2026-04').paidCurrentMonth).toBe(true)
    expect(row('T01', '2026-05').paidCurrentMonth).toBe(false)
    expect(row('T01').priorArrears).toBe(500000)
  })

  it('never looks before the tracking start', () => {
    expect(app.tenants.getPriorTrackedMonths('2026-04')).toEqual([])
    expect(app.tenants.getPriorTrackedMonths('2026-06')).toEqual(['2026-04', '2026-05'])
  })
})

describe('waived rent', () => {
  beforeEach(() => seedUnits(app.store, [unit('T01', { dueDay: 10 })]))

  it('settles the month, keeps it in the expected total and reports it as waived', () => {
    app.tenants.recordPartialPayment('T01', 200000, MONTH)
    expect(app.tenants.waiveBalance('T01', MONTH)).toBe(true)
    expect(row('T01')).toMatchObject({ paidCurrentMonth: true, waivedAmount: 300000, balance: 0 })
    const stats = app.tenants.getSummaryStats(MONTH)
    expect(stats).toMatchObject({ totalExpected: 500000, totalWaived: 300000, totalCollected: 200000 })
  })

  it('can be undone by marking unpaid', () => {
    app.tenants.recordPartialPayment('T01', 200000, MONTH)
    app.tenants.waiveBalance('T01', MONTH)
    app.tenants.setPaymentStatus('T01', false, MONTH)
    expect(row('T01')).toMatchObject({ paidCurrentMonth: false, waivedAmount: 0, balance: 300000, amountPaid: 200000 })
  })

  it('does nothing when there is nothing to waive', () => {
    app.tenants.setPaymentStatus('T01', true, MONTH)
    expect(app.tenants.waiveBalance('T01', MONTH)).toBe(false)
  })
})

describe('tenant turnover', () => {
  beforeEach(() => seedUnits(app.store, [unit('T01', { dueDay: 20 })]))

  it('is vacant when nobody lives there on the due date, and excluded from the expected total', () => {
    app.tenants.moveOutUnit('T01', '2026-06-10')
    expect(row('T01').status).toBe('vacant')
    const stats = app.tenants.getSummaryStats(MONTH)
    expect(stats).toMatchObject({ vacant: 1, totalExpected: 0, vacancyLoss: 500000 })
  })

  it('charges whoever lives there on the due date the full month', () => {
    app.tenants.moveOutUnit('T01', '2026-06-25')
    expect(row('T01').status).not.toBe('vacant')
  })

  it('gives a replacement tenant their own payment record', () => {
    app.tenants.setPaymentStatus('T01', true, '2026-05')
    app.tenants.moveOutUnit('T01', '2026-05-31')
    app.tenants.moveInUnit('T01', { tenantName: 'New', rentAmount: 600000, dueDay: 20, date: '2026-06-01' })
    expect(row('T01')).toMatchObject({ tenantName: 'New', rentAmount: 600000, paidCurrentMonth: false })
    app.tenants.setPaymentStatus('T01', true, MONTH)
    expect(row('T01').paidCurrentMonth).toBe(true)
    expect(row('T01', '2026-05')).toMatchObject({ tenantName: 'Tenant T01', paidCurrentMonth: true })
  })

  it('validates move-out and move-in dates', () => {
    app.tenants.moveOutUnit('T01', '2026-06-10')
    expect(app.tenants.validateMoveIn('T01', { tenantName: 'X', rentAmount: 1, dueDay: 1, date: '2026-06-01' })).toMatch(
      /previous move-out/,
    )
    expect(app.tenants.validateMoveIn('T01', { tenantName: 'X', rentAmount: 1, dueDay: 1, date: '2026-06-12' })).toBeNull()
  })
})

describe('validation', () => {
  it('checks unit fields', () => {
    const ok = { address: 'A', tenantName: 'B', rentAmount: 100, dueDay: 5 }
    expect(app.tenants.validateUnit(ok)).toBeNull()
    expect(app.tenants.validateUnit({ ...ok, address: ' ' })).toMatch(/Address/)
    expect(app.tenants.validateUnit({ ...ok, tenantName: '' })).toMatch(/name/)
    expect(app.tenants.validateUnit({ ...ok, rentAmount: 0 })).toMatch(/Rent/)
    expect(app.tenants.validateUnit({ ...ok, dueDay: 32 })).toMatch(/Due day/)
  })

  it('checks dates', () => {
    expect(app.tenants.validateDate('2026-06-15')).toBeNull()
    expect(app.tenants.validateDate('2026-02-30')).not.toBeNull()
    expect(app.tenants.validateDate('15/06/2026')).not.toBeNull()
    expect(app.tenants.validateDate('')).not.toBeNull()
  })
})

describe('ordering and summary', () => {
  it('sorts overdue, due soon, upcoming, paid, then vacant', () => {
    seedUnits(app.store, [
      unit('A', { dueDay: 28 }), // upcoming
      unit('B', { dueDay: 16 }), // due soon
      unit('C', { dueDay: 5 }), // overdue
      unit('D', { dueDay: 1 }), // paid below
      unit('E', { dueDay: 20 }), // vacant below
    ])
    app.tenants.setPaymentStatus('D', true, MONTH)
    app.tenants.moveOutUnit('E', '2026-06-01')
    expect(app.tenants.getAllTenants(MONTH).map((r) => r.status)).toEqual([
      'overdue',
      'due-soon',
      'upcoming',
      'paid',
      'vacant',
    ])
  })

  it('totals expected, collected and each status bucket', () => {
    seedUnits(app.store, [unit('A', { dueDay: 5 }), unit('B', { dueDay: 5, rentAmount: 300000 }), unit('C', { dueDay: 28 })])
    app.tenants.setPaymentStatus('A', true, MONTH)
    app.tenants.recordPartialPayment('B', 100000, MONTH)
    expect(app.tenants.getSummaryStats(MONTH)).toMatchObject({
      total: 3,
      paid: 1,
      overdue: 1,
      upcoming: 1,
      totalExpected: 1300000,
      totalCollected: 600000,
      totalOverdue: 200000,
      totalUpcoming: 500000,
    })
  })

  it('moves a unit to the front of its status group', () => {
    const rows = [
      { id: 'a', status: 'paid' },
      { id: 'b', status: 'paid' },
      { id: 'c', status: 'overdue' },
    ]
    expect(app.tenants.idsWithFirstInStatus(rows, 'b')).toEqual(['b', 'a', 'c'])
  })
})

describe('units', () => {
  it('adds, edits and deletes a unit', () => {
    const id = app.tenants.addUnit({ address: 'Calle 1', tenantName: 'Ana', rentAmount: 400000, dueDay: 10 })
    expect(app.tenants.getUnits().map((u) => u.id)).toEqual([id])
    app.tenants.updateUnit(id, { address: 'Calle 2', tenantName: 'Ana M', rentAmount: 450000, dueDay: 12 })
    expect(app.tenants.getUnits()[0]).toMatchObject({ address: 'Calle 2', tenantName: 'Ana M', rentAmount: 450000 })
    app.tenants.deleteUnit(id)
    expect(app.tenants.getUnits()).toEqual([])
  })

  it('sorts addresses naturally', () => {
    seedUnits(app.store, [unit('A', { address: 'Gris 10' }), unit('B', { address: 'Gris 2' })])
    expect(app.tenants.getUnits().map((u) => u.address)).toEqual(['Gris 2', 'Gris 10'])
  })
})
