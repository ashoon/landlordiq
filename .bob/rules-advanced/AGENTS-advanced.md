# LandlordIQ — Advanced Mode Context

Extends the root `AGENTS.md` with context for advanced operations: debugging, performance,
refactoring, and non-standard tooling tasks.

---

## Known Non-Issues (do not flag these)

| Observation | Why it is not a problem |
|---|---|
| Two JS chunks in `dist/assets/` (`index-*.js` ~341 KB, `Analytics-*.js` ~406 KB) | `<Analytics>` is lazy-loaded in `App.jsx`, so Recharts only loads on the Analytics tab |
| `fsevents` install-scripts warning | macOS file-watcher; benign |
| `npm` version advisory | Not relevant to the app |
| `void refreshKey` in SummaryStrip | Intentional; suppresses linter unused-var warning on a prop used only for re-render triggering |

## Performance Notes

- `getAllTenants()` reads the in-memory store cache (`store.js`) on every call — no module-level caching of derived data.
  Intentional for correctness. At ~26 units plus loans this is negligible.
- `insights.js` and `paymentHistory.js` call `getAllTenants()` once per tracked month (up to 6 for insights); keep it that way
  rather than caching.
- `<Analytics>` is lazy-loaded (`React.lazy` + `Suspense` in `App.jsx`); Recharts lives in its own chunk.

## Debugging Tips

- Data lives in `localStorage` under `landlordiq_<name>` (`settings`, `units`, `tenancies`, `payments`, `expenses`, `taxes`,
  `loans`). Open DevTools → Application → localStorage. Only `store.js` may write to it from code.
- Sync state: `landlordiq_drive_meta` (connected, fileId, dirty, …) and `landlordiq_drive_base` (last synced copy). Neither is uploaded.
- A merge saves this device's data first under `landlordiq_local_backup`.
- To simulate a different "today" for status testing: temporarily override `new Date()` in `tenants.js`.
- Tests live in `tests/`. `freshApp()` in `tests/helpers.js` loads the data modules with an empty fake `localStorage` and a
  frozen clock (Monday 15 June 2026), so status and lateness results never depend on the real date.
- Drive sync tests use `freshDrive()` in `tests/drive-helpers.js`: the real `driveSync.js` runs against an in-memory fake of
  Google sign-in and the Drive v3 API (`createFakeDrive()`: folders, files, versions, checksums, move, trash, injected
  failures). Pass the same `storage` and `drive` to a second `freshDrive()` to simulate a page reload or another device.

## Extension Points

- **Backend:** the data layer is `store.js` (+ `driveSync.js`); a server would replace those, not the components.
- **Routing:** tabs already use hash routing in `App.jsx` (`#/analytics`); `vite.config.js` has `base: './'` for GitHub Pages.
- **More units:** the grid is CSS-grid responsive; no layout changes needed.
