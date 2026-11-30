import { vi } from 'vitest'

/** Monday 15 June 2026, midday. Fixed so status / lateness results never depend on the real date. */
export const TODAY = '2026-06-15T12:00:00'

export function fakeStorage() {
  const mem = {}
  return {
    getItem: (k) => (k in mem ? mem[k] : null),
    setItem: (k, v) => {
      mem[k] = String(v)
    },
    removeItem: (k) => {
      delete mem[k]
    },
    key: (i) => Object.keys(mem)[i] ?? null,
    get length() {
      return Object.keys(mem).length
    },
  }
}

/**
 * Loads fresh copies of the data modules with an empty fake localStorage and a fixed "today".
 * store.js keeps an in-memory cache, so every test starts from a clean module registry.
 *
 * @param {string} [now] - local date-time to freeze, defaults to TODAY
 */
export async function freshApp(now = TODAY) {
  vi.resetModules()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(now))
  vi.stubGlobal('localStorage', fakeStorage())
  const [store, tenants, loans, insights, merge, financials] = await Promise.all([
    import('../src/data/store.js'),
    import('../src/data/tenants.js'),
    import('../src/data/loans.js'),
    import('../src/data/insights.js'),
    import('../src/data/merge.js'),
    import('../src/data/financials.js'),
  ])
  return { store, tenants, loans, insights, merge, financials }
}

/** Puts rent units straight into the store (addUnit would give every unit the same id under a frozen clock). */
export function seedUnits(store, units) {
  store.setData('units', {
    added: units.map((u) => ({ phone: '', paidCurrentMonth: false, ...u })),
    seeded: true,
  })
}

/** A typical unit: rent 500,000 due on the 20th unless overridden. */
export const unit = (id, extra = {}) => ({
  id,
  address: `Calle ${id}`,
  tenantName: `Tenant ${id}`,
  rentAmount: 500000,
  dueDay: 20,
  ...extra,
})
