# LandlordIQ — Ask Mode Context

Extends the root `AGENTS.md` with guidance for answering questions about this project.

---

## Quick Reference

### What the app does
- Two-tab SPA (hash routing: `#/analytics`): **Units Dashboard** (rent status grid, Manage Units, Loans Given) +
  **Financial Analytics** (KPIs, charts, maintenance, tax, payment history, tenant insights)
- No backend. Tenants, payments, expenses, taxes and loans live in browser `localStorage` and, optionally, a JSON file
  on the user's own Google Drive
- English and Spanish, light and dark mode; currency is COP
- No tenant data is in the source or the build (`private/tenants.json` is git-ignored)

### Where to find things

| Question | Look here |
|---|---|
| How is status calculated? | `src/data/tenants.js` → `getStatusForTenant()` |
| Where is the data stored? | `src/data/store.js` (only module touching `localStorage`) |
| How does Drive sync / merging work? | `src/data/driveSync.js`, `src/data/merge.js` |
| How do loans work? | `src/data/loans.js`, `src/components/dashboard/ManageLoans.jsx` |
| Who pays late / in parts? | `src/data/insights.js`, `analytics/TenantInsights.jsx` |
| How does the tab switch work? | `src/App.jsx` — `activeTab` from the URL hash |
| How do translations work? | `src/data/i18n.js` (`t()`), `src/data/translations.es.js` |
| How are charts built? | `src/components/analytics/` — each chart is its own Recharts component |
| How is it deployed? | `README.md`, `.github/workflows/deploy.yml` (GitHub Pages) |
| Architecture / cost plans | `landlordiq-demo/plans/` (next to this project folder) |

### Key facts
- Store keys: `landlordiq_<name>` for `settings`, `units`, `tenancies`, `payments`, `expenses`, `taxes`, `loans`
- Maintenance categories: General Repairs, Plumbing, Electrical, Other
- Amounts are entered in COP mil in forms and stored as full pesos

### Build output
- `npm run build` → `dist/`, main chunk ~341 KB plus a lazy-loaded Analytics chunk ~406 KB (Recharts); no chunk-size warning
- `npm run lint` runs oxlint
