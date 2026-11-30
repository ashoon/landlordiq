# LandlordIQ — Plan Mode Context

Extends the root `AGENTS.md` with guidance specific to planning and architecture decisions.

---

## Architectural Boundaries (do not cross without discussion)

| Boundary | Reason |
|---|---|
| No backend / server | The app deploys as static files (GitHub Pages); data is in the browser and the user's own Google Drive |
| No global state library | Small enough for prop-drilling + `store.js` events |
| No TypeScript | Project is JSX only; adding TS requires config changes |
| No tenant data in source or build | Privacy: `private/tenants.json` is git-ignored and only read under `npm run dev` |
| Only `store.js` touches `localStorage` | Keeps sync, merge and backups consistent |

## Current State

The original implementation steps (dashboard, analytics, polish) are done. Since then the app gained: Drive sync with
three-way merge and shared files, tenant turnover, part payments, waivers, notes, attachments, loans, tenant insights,
payment history, dark mode and Spanish. Finished and planned work is described in `AGENTS.md` and
`tenant-insights-plan.md`. Possible later work: tests for `driveSync.js`, splitting `tenants.js` / `driveSync.js`,
maintenance per tenant, a free-text note per tenant.

## Decision Log

| Decision | Rationale |
|---|---|
| `statsKey` in App drives SummaryStrip refresh | Avoids prop-drilling a setter through Dashboard → UnitCard |
| Status is computed, never stored | `getStatusForTenant()` derives it from dates and payments |
| Tenancy and payment `payKey` | A replacement tenant never inherits the previous tenant's payments or insights |
| Three-way merge for Drive sync | Two people can edit at once without losing changes |
| Loans reuse the payment overrides and `UnitCard` | Same colours and part-payment panel; excluded from rent totals |
| No `personId` across tenancies | Deliberately left out; see "Cédula" in `AGENTS.md` |
| Tailwind v3 (not v4) | v4 changes the config format; v3 is stable and widely documented |

## When Proposing Changes

- Read the relevant section of `AGENTS.md` first; check `landlordiq-demo/plans/01-architecture-overview.md` for structural changes.
- New stored data needs a store key in `store.js` (and `merge.js` must handle it: items need an `id`) and a note in `AGENTS.md`.
- Derived values are computed in `src/data/`, not in components.
- New user-visible text needs a Spanish entry in `translations.es.js`.
- Say plainly what a change does *not* affect (status, totals, sort order) when it touches payment logic.
