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

const newLoan = (extra = {}) =>
  app.loans.addLoan({ borrowerName: 'Borrower', principalAmount: 5000000, monthlyAmount: 100000, dueDay: 15, ...extra })
const loanRow = (id, month = MONTH) => app.loans.getLoanRowsForMonth(month).find((r) => r.id === id)

describe('loan validation', () => {
  const ok = { borrowerName: 'B', principalAmount: 1000, monthlyAmount: 0, dueDay: 30 }
  it('accepts a zero-interest loan', () => {
    expect(app.loans.validateLoan(ok)).toBeNull()
  })
  it('rejects bad fields', () => {
    expect(app.loans.validateLoan({ ...ok, borrowerName: ' ' })).toMatch(/borrower/)
    expect(app.loans.validateLoan({ ...ok, principalAmount: 0 })).toMatch(/principal/)
    expect(app.loans.validateLoan({ ...ok, monthlyAmount: -1 })).toMatch(/monthly/)
    expect(app.loans.validateLoan({ ...ok, dueDay: 32 })).toMatch(/due day/)
    expect(app.loans.validateLoan({ ...ok, startDate: '2026-13-01' })).toMatch(/start date/)
    expect(app.loans.validateLoan({ ...ok, capitalDueDate: 'x' })).toMatch(/capital due date/)
  })
  it('refuses to add an invalid loan', () => {
    expect(() => app.loans.addLoan({ ...ok, principalAmount: 0 })).toThrow()
  })
})

describe('loan rows', () => {
  it('shows one row per active loan, shaped like a rent row', () => {
    const loan = newLoan()
    expect(loanRow(loan.id)).toMatchObject({
      isLoan: true,
      rentAmount: 100000,
      dueDate: '2026-06-15',
      paidCurrentMonth: false,
      status: 'due-soon',
    })
  })

  it('does not show a loan in months before its start date, or once settled', () => {
    const loan = newLoan({ startDate: '2026-06-01' })
    expect(loanRow(loan.id, '2026-05')).toBeUndefined()
    app.loans.settleLoan(loan.id)
    expect(app.loans.getLoanRowsForMonth(MONTH)).toEqual([])
    app.loans.reactivateLoan(loan.id)
    expect(loanRow(loan.id)).toBeDefined()
  })

  it('treats a day of 30 or more as the last day of the month', () => {
    const loan = newLoan({ dueDay: 30, startDate: '2026-01-01' })
    expect(loanRow(loan.id, '2026-02').dueDate).toBe('2026-02-28')
  })

  it('counts a month owing nothing as paid', () => {
    const loan = newLoan({ monthlyAmount: 0 })
    expect(loanRow(loan.id)).toMatchObject({ paidCurrentMonth: true, status: 'paid', balance: 0 })
  })

  it('asks for capital plus instalment in the capital-due month', () => {
    const loan = newLoan({ capitalDueDate: '2026-06-20', startDate: '2026-01-01' })
    expect(loanRow(loan.id)).toMatchObject({ isCapitalMonth: true, rentAmount: 5100000 })
    expect(loanRow(loan.id, '2026-05').rentAmount).toBe(100000)
  })

  it('stays out of the rent figures', () => {
    seedUnits(app.store, [unit('T01')])
    newLoan()
    expect(app.tenants.getSummaryStats(MONTH).total).toBe(1)
    expect(app.tenants.getAllTenants(MONTH)).toHaveLength(1)
  })
})

describe('loan payments', () => {
  it('marks paid with today as the paid date, and unpaid again', () => {
    const loan = newLoan()
    app.loans.setLoanPaymentStatus(loan.id, true, MONTH)
    expect(loanRow(loan.id)).toMatchObject({ paidCurrentMonth: true, paidDate: '2026-06-15', status: 'paid' })
    app.loans.setLoanPaymentStatus(loan.id, false, MONTH)
    expect(loanRow(loan.id)).toMatchObject({ paidCurrentMonth: false, paidDate: null })
  })

  it('takes part payments until the month is complete', () => {
    const loan = newLoan()
    app.loans.recordLoanPartialPayment(loan.id, 40000, MONTH, '2026-06-10')
    expect(loanRow(loan.id)).toMatchObject({ paidCurrentMonth: false, amountPaid: 40000, balance: 60000 })
    app.loans.recordLoanPartialPayment(loan.id, 60000, MONTH, '2026-06-12')
    expect(loanRow(loan.id)).toMatchObject({ paidCurrentMonth: true, paidDate: '2026-06-12', balance: 0 })
  })

  it('applies a payment to the oldest unpaid month first', () => {
    app.store.setData('settings', { trackingStart: '2026-04' })
    const loan = newLoan({ startDate: '2026-04-01' })
    expect(loanRow(loan.id).priorArrears).toBe(200000)
    app.loans.recordLoanPartialPayment(loan.id, 100000, MONTH)
    expect(loanRow(loan.id, '2026-04').paidCurrentMonth).toBe(true)
    expect(loanRow(loan.id).priorArrears).toBe(100000)
  })

  it('marking paid also settles earlier unpaid months', () => {
    app.store.setData('settings', { trackingStart: '2026-04' })
    const loan = newLoan({ startDate: '2026-04-01' })
    app.loans.setLoanPaymentStatus(loan.id, true, MONTH)
    expect(loanRow(loan.id).priorArrears).toBe(0)
  })

  it('lets the capital be paid in parts in the capital-due month', () => {
    const loan = newLoan({ capitalDueDate: '2026-06-20' })
    app.loans.recordLoanPartialPayment(loan.id, 200000, MONTH)
    expect(loanRow(loan.id)).toMatchObject({ paidCurrentMonth: false, balance: 4900000 })
    app.loans.recordLoanPartialPayment(loan.id, 4900000, MONTH)
    expect(loanRow(loan.id)).toMatchObject({ paidCurrentMonth: true, balance: 0 })
  })

  it('rejects bad payment input', () => {
    const loan = newLoan()
    expect(app.loans.recordLoanPartialPayment(loan.id, 0, MONTH)).toBeNull()
    expect(app.loans.recordLoanPartialPayment(loan.id, 1000, MONTH, 'bad')).toBeNull()
    expect(app.loans.recordLoanPartialPayment('missing', 1000, MONTH)).toBeNull()
  })

  it('edits a due date for one month only', () => {
    const loan = newLoan()
    app.loans.setLoanDueDate(loan.id, '2026-06-25', MONTH)
    expect(loanRow(loan.id).dueDate).toBe('2026-06-25')
    expect(loanRow(loan.id, '2026-07').dueDate).toBe('2026-07-15')
  })
})

describe('deleting and editing loans', () => {
  it('removes the loan and its payment records, and leaves other payments alone', () => {
    seedUnits(app.store, [unit('T01')])
    app.tenants.setPaymentStatus('T01', true, MONTH)
    const loan = newLoan()
    app.loans.setLoanPaymentStatus(loan.id, true, MONTH)
    app.loans.deleteLoan(loan.id)
    expect(app.loans.getLoans()).toEqual([])
    expect(Object.keys(app.store.getData('payments'))).toEqual(['2026-06:T01'])
  })

  it('updates a loan and keeps it valid', () => {
    const loan = newLoan()
    app.loans.updateLoan(loan.id, { borrowerName: ' New Name ', monthlyAmount: 120000 })
    expect(app.loans.getLoans()[0]).toMatchObject({ borrowerName: 'New Name', monthlyAmount: 120000 })
    expect(() => app.loans.updateLoan(loan.id, { principalAmount: 0 })).toThrow()
  })
})

describe('maintenance and tax records', () => {
  it('validates, adds and totals expenses for the month', () => {
    const { financials } = app
    expect(financials.validateExpense({ category: 'Nope', amount: 5 })).toMatch(/category/)
    expect(financials.validateExpense({ category: 'Plumbing', amount: 0 })).toMatch(/Amount/)
    expect(financials.validateExpense({ category: 'Plumbing', amount: 10_000_000 })).toBeNull()
    expect(financials.validateExpense({ category: 'Plumbing', amount: 10_000_001 })).toMatch(/10 million/)
    financials.addExpense(MONTH, { category: 'Plumbing', amount: 120000 })
    financials.addExpense(MONTH, { category: 'Plumbing', amount: 80000 })
    financials.addExpense(MONTH, { category: 'Electrical', amount: 50000 })
    expect(financials.getFinancials(MONTH).selected.maintenanceCosts).toMatchObject({
      Plumbing: 200000,
      Electrical: 50000,
      'General Repairs': 0,
    })
    expect(financials.getExpenses(MONTH)).toHaveLength(3)
  })

  it('allows one tax payment per year and counts it in the month it was paid', () => {
    const { financials } = app
    expect(financials.validateTaxPayment({ year: 2026, amount: 900000, paidDate: '2026-06-10' })).toBeNull()
    expect(financials.validateTaxPayment({ year: 2026, amount: 12_000_000, paidDate: '2026-06-10' })).toBeNull()
    expect(financials.validateTaxPayment({ year: 2026, amount: 12_000_001, paidDate: '2026-06-10' })).toMatch(/12 million/)
    financials.addTaxPayment({ year: 2026, amount: 900000, paidDate: '2026-06-10' })
    expect(financials.validateTaxPayment({ year: 2026, amount: 1, paidDate: '2026-06-11' })).toMatch(/already recorded/)
    expect(financials.getFinancials(MONTH).selected.propertyTax).toBe(900000)
  })
})
