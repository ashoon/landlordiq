import { afterEach, describe, expect, it, vi } from 'vitest'
import { BACKUP_PREFIX, cleanupDrive, expense, freshDrive } from './drive-helpers.js'

afterEach(cleanupDrive)

// "Today" is 15 June 2026 (see helpers.js)
const TODAY_BACKUP = `${BACKUP_PREFIX}2026-06-15.json`

async function connected(options) {
  const app = await freshDrive(options)
  app.sync.initDriveSync()
  app.store.setData('expenses', [expense('E1')])
  await app.sync.connect()
  await app.settle()
  return app
}

const backupNames = (app) => app.drive.backups().map((f) => f.name).sort()
const daysAgo = (days) => new Date(Date.now() - days * 86_400_000).toISOString()

describe('daily backup', () => {
  it('writes one backup next to the data file after the first sync, holding the synced data', async () => {
    const app = await connected()
    expect(backupNames(app)).toEqual([TODAY_BACKUP])
    const [backup] = app.drive.backups()
    expect(app.drive.folderPath(backup)).toBe('Colombia/Apartments')
    const saved = JSON.parse(backup.content)
    expect(saved).toMatchObject({ app: 'landlordiq', schema: 1 })
    expect(saved.data.expenses.map((e) => e.id)).toEqual(['E1'])
  })

  it('writes no second backup on the same day, however many times it syncs', async () => {
    const app = await connected()
    for (const id of ['E2', 'E3']) {
      app.store.setData('expenses', [...app.store.getData('expenses'), expense(id)])
      await app.sync.flush()
      await app.settle()
    }
    expect(app.drive.remoteData().expenses).toHaveLength(3)
    expect(backupNames(app)).toEqual([TODAY_BACKUP])
  })

  it('writes a new backup on a new day', async () => {
    const app = await connected()
    vi.setSystemTime(new Date('2026-06-16T09:00:00'))
    app.store.setData('expenses', [expense('E1'), expense('E2')])
    await app.sync.flush()
    await app.settle()
    expect(backupNames(app)).toEqual([TODAY_BACKUP, `${BACKUP_PREFIX}2026-06-16.json`])
    expect(JSON.parse(app.drive.backups()[1].content).data.expenses).toHaveLength(2)
  })

  it('also backs up after a plain reconnect with unchanged data', async () => {
    const app = await connected()
    app.drive.files.get(app.drive.backups()[0].id).trashed = true // the user deleted it
    const page = await freshDrive({ storage: app.storage, drive: app.drive })
    page.sync.initDriveSync()
    await page.settle()
    expect(backupNames(page)).toEqual([TODAY_BACKUP])
  })

  it('does not back up while edits are still waiting to upload, then backs up what was finally synced', async () => {
    const app = await connected()
    vi.setSystemTime(new Date('2026-06-16T09:00:00'))
    app.store.setData('expenses', [expense('E1'), expense('E2')])
    // Edit again while that upload is running: the sync ends "unsynced", so no backup yet
    const real = app.drive.fetch
    let edited = false
    vi.stubGlobal('fetch', async (url, options) => {
      if (!edited && options?.method === 'PATCH' && String(url).includes('/upload/')) {
        edited = true
        app.store.setData('expenses', [expense('E1'), expense('E2'), expense('E3')])
      }
      return real(url, options)
    })
    await app.sync.flush()
    expect(app.sync.getStatus().state).toBe('unsynced')
    expect(backupNames(app)).toEqual([TODAY_BACKUP])
    await vi.advanceTimersByTimeAsync(1500)
    await app.settle()
    expect(app.sync.getStatus().state).toBe('synced')
    expect(app.drive.remoteData().expenses).toHaveLength(3)
    const names = backupNames(app)
    expect(names).toEqual([TODAY_BACKUP, `${BACKUP_PREFIX}2026-06-16.json`])
    expect(JSON.parse(app.drive.backups().find((f) => f.name.endsWith('06-16.json')).content).data.expenses).toHaveLength(3)
  })

  it('never writes backups for a shared file', async () => {
    const drive = (await freshDrive()).drive
    const file = drive.add({ name: 'landlordiq-data.json', parents: ['theirs'], content: JSON.stringify({ data: { expenses: [expense('S1')] } }) })
    const app = await freshDrive({ drive, apiKey: 'key' })
    app.sync.initDriveSync()
    app.picked.id = file.id
    await app.sync.openSharedFile()
    await app.settle()
    expect(app.drive.backups()).toHaveLength(0)
  })

  it('does not break syncing when the backup fails', async () => {
    const app = await freshDrive()
    app.sync.initDriveSync()
    app.store.setData('expenses', [expense('E1')])
    app.drive.failNext(500, (r) => r.method === 'POST' && r.body.includes(BACKUP_PREFIX))
    await app.sync.connect()
    await app.settle()
    expect(app.sync.getStatus().state).toBe('synced')
    expect(app.drive.backups()).toHaveLength(0)
    expect(app.drive.remoteData().expenses).toHaveLength(1)
  })
})

describe('backup retention', () => {
  async function withOldBackups() {
    const app = await freshDrive()
    app.sync.initDriveSync()
    app.store.setData('expenses', [expense('E1')])
    // Backups already in the folder from earlier days (created before the first sync makes the folder, so set up the path first)
    await app.sync.connect()
    await app.settle()
    const parent = app.drive.dataFile().parents[0]
    const mk = (name, createdTime) => app.drive.add({ name, parents: [parent], createdTime, content: '{}' })
    return {
      app,
      parent,
      old: mk(`${BACKUP_PREFIX}2026-03-01.json`, daysAgo(106)),
      justOver: mk(`${BACKUP_PREFIX}2026-04-14.json`, daysAgo(61)),
      justUnder: mk(`${BACKUP_PREFIX}2026-04-16.json`, daysAgo(59)),
      recent: mk(`${BACKUP_PREFIX}2026-06-10.json`, daysAgo(5)),
    }
  }

  it('deletes backups older than 60 days and keeps newer ones', async () => {
    const { app, old, justOver, justUnder, recent } = await withOldBackups()
    app.store.setData('expenses', [expense('E1'), expense('E2')])
    await app.sync.flush()
    await app.settle()
    expect(app.drive.files.has(old.id)).toBe(false)
    expect(app.drive.files.has(justOver.id)).toBe(false)
    expect(app.drive.files.has(justUnder.id)).toBe(true)
    expect(app.drive.files.has(recent.id)).toBe(true)
  })

  it('only touches backup files, never the data file or other files in the folder', async () => {
    const { app, parent } = await withOldBackups()
    const other = app.drive.add({ name: 'notes.txt', parents: [parent], createdTime: daysAgo(400), content: 'hi' })
    app.store.setData('expenses', [expense('E1'), expense('E2')])
    await app.sync.flush()
    await app.settle()
    expect(app.drive.files.has(other.id)).toBe(true)
    expect(app.drive.dataFile()).toBeDefined()
  })

  it('keeps syncing when deleting an old backup fails', async () => {
    const { app, old } = await withOldBackups()
    app.drive.failNext(403, (r) => r.method === 'DELETE')
    app.store.setData('expenses', [expense('E1'), expense('E2')])
    await app.sync.flush()
    await app.settle()
    expect(app.drive.files.has(old.id)).toBe(true)
    expect(app.sync.getStatus().state).toBe('synced')
  })
})
