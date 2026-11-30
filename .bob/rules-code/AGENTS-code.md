# LandlordIQ — Code Mode Context

Extends the root `AGENTS.md` with guidance specific to writing and modifying code in this project.

---

## Working in This Codebase

### File ownership rules
- **UI only** → `src/components/`
- **Data & logic** → `src/data/` (never put transforms inside components)
- **Storage** → only `src/data/store.js` touches `localStorage`; everything else uses its API
- **Styles** → Tailwind classes on JSX elements; `src/styles/index.css` for base layer and colour variables only

### Component pattern
Every component file follows this shape:
```jsx
/**
 * ComponentName — one-line description.
 *
 * @param {{ propA: Type, propB: Type }} props
 */
export default function ComponentName({ propA, propB }) {
  // ...
}
```
No default export at the bottom — `export default function` inline.

### State refresh pattern
Data changes re-render through keys, not a state library:
1. A card calls a handler from `Dashboard.jsx` (`onTogglePaid`, part payment, date edits, …).
2. The handler calls the data function (`setPaymentStatus`, `recordPartialPayment`, or the `*Loan*` equivalents for loan rows),
   then bumps `refreshKey` and calls `onStatsChange()`.
3. `App` bumps `statsKey`, so `SummaryStrip` re-reads. Remote (Drive / other-tab) changes bump `dataKey`, which remounts the views.

Do not add module-level caching of derived data to `tenants.js` — the read-on-every-call pattern is intentional.

### Rules that are easy to forget
- **All user-visible text goes through `t()`** and needs an entry in `src/data/translations.es.js` (the English text is the key).
- Money: `formatCurrency()`, `formatMil()` or `formatCurrencyMil()` from `src/data/currency.js`; forms take COP mil (`milToAmount()`).
- Loan rows (`isLoan: true`) share `UnitCard` and the Dashboard handlers with rent rows; check both when changing either.
- Use `bg-surface` and the theme variables, not `bg-white` / `bg-gray-900` (see "Look & feel" in `AGENTS.md`).
- Update `AGENTS.md` when you change the data model or add files.

### Adding a new component
1. Place it in the correct subfolder (`layout/`, `dashboard/`, `analytics/` or `common/`).
2. Add a JSDoc block above the function.
3. Import it in the parent orchestrator (`App.jsx`, `Dashboard.jsx`, or `Analytics.jsx`).
4. Do not import it anywhere else without a good reason.

### Recharts usage
- Always wrap charts in `<ResponsiveContainer width="100%" height={N}>`.
- Use `tickFormatter={formatMil}` on axes and `formatter={formatCurrency}` on `<Tooltip>`.
- Colours come from `getChartColors()` (`theme.js`), not hardcoded values.

### Tailwind gotchas
- Content paths are `["./index.html","./src/**/*.{js,jsx}"]` — no TypeScript.
- Never construct class names dynamically with template literals (Tailwind purges them).
  Use full class name strings: `'border-green-500 bg-green-50'` — not `'border-' + color`.
- Status colour maps are defined as plain objects in each component that needs them.

### Running the project
```bash
npm run dev       # http://localhost:5173
npm run lint      # oxlint — must report 0 warnings
npm test          # Vitest (tests/): run after changing anything in src/data/ (including Drive sync); add a test for new rules
npm run build     # dist/ — verify zero errors before committing
```
