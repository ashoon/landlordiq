import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanupDrive, expense, freshDrive } from './drive-helpers.js'

afterEach(cleanupDrive)

/** A page with sync wired up (as App does on start). */
async function start(options) {
  const app = await freshDrive(options)
  app.sync.initDriveSync()
  return app
}

/** A page that has data and is connected to an empty Drive, so the data file now exists. */
async function startConnected(expenses = [expense('E1')], options) {
  const app = await start(options)
  app.store.setData('expenses', expenses)
  await app.sync.connect()
  await app.settle()
  return app
}

const remoteIds = (app) => app.drive.remoteData().expenses.map((e) => e.id).sort()
const localIds = (app) => app.store.getData('expenses').map((e) => e.id).sort()
const state = (app) => app.sync.getStatus().state
const edit = (app, ...ids) => app.store.setData('expenses', ids.map((id) => expense(id)))

describe('without a Google client ID', () => {
  it('stays local-only and never calls Drive', async () => {
    const app = await start({ clientId: '' })
    expect(app.sync.isDriveConfigured()).toBe(false)
    expect(state(app)).toBe('disabled')
    await app.sync.connect()
    app.store.setData('expenses', [expense('E1')])
    await app.settle()
    expect(app.drive.requests).toHaveLength(0)
    expect(app.sync.isUploadAvailable()).toBe(false)
  })

  it('only offers the shared-file picker with both a client ID and an API key', async () => {
    expect((await freshDrive({ apiKey: '' })).sync.isPickerConfigured()).toBe(false)
    expect((await freshDrive({ apiKey: 'key' })).sync.isPickerConfigured()).toBe(true)
  })
})

describe('status', () => {
  it('starts disconnected and tells listeners about changes', async () => {
    const app = await start()
    expect(state(app)).toBe('disconnected')
    let calls = 0
    const unsubscribe = app.sync.subscribeStatus(() => (calls += 1))
    app.store.setData('expenses', [expense('E1')])
    await app.sync.connect()
    expect(calls).toBeGreaterThan(0)
    unsubscribe()
    const before = calls
    await app.sync.disconnect()
    expect(calls).toBe(before)
  })

  it('shows Google detail before the message', async () => {
    const app = await start()
    expect(app.sync.describeStatus({ message: 'Hello', detail: 'Detail' })).toBe('Detail Hello')
    expect(app.sync.describeStatus({ message: '', detail: '' })).toBe('')
  })
})

describe('connecting', () => {
  it('creates the data file in Colombia/Apartments, reusing folders that exist', async () => {
    const app = await startConnected()
    expect(app.drive.folderPath(app.drive.dataFile())).toBe('Colombia/Apartments')
    expect(remoteIds(app)).toEqual(['E1'])
    expect(state(app)).toBe('synced')
    const folders = [...app.drive.files.values()].filter((f) => f.mimeType.includes('folder'))
    expect(folders.map((f) => f.name)).toEqual(['Colombia', 'Apartments'])

    // A second device connecting to the same Drive finds the same folders and file
    const other = await start({ drive: app.drive })
    await other.sync.connect()
    await other.settle()
    expect([...app.drive.files.values()].filter((f) => f.mimeType.includes('folder'))).toHaveLength(2)
    expect(localIds(other)).toEqual(['E1'])
  })

  it('remembers the signed-in account and the connection', async () => {
    const app = await startConnected()
    const meta = app.store.getMeta()
    expect(meta).toMatchObject({ connected: true, fileId: app.drive.dataFile().id, dirty: false, shared: false })
    expect(meta.loginHint).toBe('owner@example.com')
    expect(meta.lastSynced).toBeTruthy()
    expect(app.store.getBase().expenses).toHaveLength(1)
  })

  it('opens one sign-in popup even when clicked twice', async () => {
    const app = await start()
    app.store.setData('expenses', [expense('E1')])
    await Promise.all([app.sync.connect(), app.sync.connect()])
    expect(app.token.prompts).toEqual([''])
  })

  it('loads the Drive copy onto an empty device without making a safety copy', async () => {
    const drive = (await freshDrive()).drive
    drive.setRemote({ expenses: [expense('R1')] })
    const app = await start({ drive })
    await app.sync.connect()
    await app.settle()
    expect(localIds(app)).toEqual(['R1'])
    expect(state(app)).toBe('synced')
    expect(app.storage.getItem('landlordiq_local_backup')).toBeNull()
  })

  it('uploads this device when the Drive file is empty', async () => {
    const drive = (await freshDrive()).drive
    drive.setRemote({})
    const app = await start({ drive })
    app.store.setData('expenses', [expense('L1')])
    await app.sync.connect()
    expect(remoteIds(app)).toEqual(['L1'])
  })

  it('does not upload when both sides already agree', async () => {
    const drive = (await freshDrive()).drive
    drive.setRemote({ expenses: [expense('E1')] })
    const app = await start({ drive })
    app.store.setData('expenses', [expense('E1')])
    await app.sync.connect()
    expect(app.drive.uploads()).toHaveLength(0)
    expect(state(app)).toBe('synced')
  })

  it('moves a data file found in My Drive into the folder, without treating the move as an edit', async () => {
    const drive = (await freshDrive()).drive
    drive.setRemote({ expenses: [expense('R1')] }, ['root'])
    const app = await start({ drive })
    await app.sync.connect()
    await app.settle()
    expect(drive.folderPath(drive.dataFile())).toBe('Colombia/Apartments')
    const downloads = drive.downloads().length
    app.doc.fire('visibilitychange')
    await app.settle()
    expect(drive.downloads().length).toBe(downloads) // version bump from the move is not a change
    expect(state(app)).toBe('synced')
  })

  it('returns to Disconnected when the sign-in popup is closed', async () => {
    const app = await start({ auth: 'popup_closed' })
    await app.sync.connect()
    expect(state(app)).toBe('disconnected')
    expect(app.drive.requests).toHaveLength(0)
  })
})

describe('first-time conflict (no common ancestor)', () => {
  async function conflicted() {
    const drive = (await freshDrive()).drive
    drive.setRemote({ expenses: [expense('R1')] })
    const app = await start({ drive })
    app.store.setData('expenses', [expense('L1')])
    await app.sync.connect()
    await app.settle()
    return app
  }

  it('asks which copy to keep and changes nothing meanwhile', async () => {
    const app = await conflicted()
    expect(state(app)).toBe('conflict')
    expect(localIds(app)).toEqual(['L1'])
    expect(remoteIds(app)).toEqual(['R1'])
  })

  it('holds local edits while the question is open', async () => {
    const app = await conflicted()
    edit(app, 'L1', 'L2')
    await app.sync.flush()
    await app.settle()
    expect(remoteIds(app)).toEqual(['R1'])
    expect(state(app)).toBe('conflict')
  })

  it('"mine" overwrites Drive with this device', async () => {
    const app = await conflicted()
    await app.sync.resolveConflict('mine')
    expect(remoteIds(app)).toEqual(['L1'])
    expect(state(app)).toBe('synced')
  })

  it('"drive" replaces this device and keeps a safety copy of what it had', async () => {
    const app = await conflicted()
    await app.sync.resolveConflict('drive')
    expect(localIds(app)).toEqual(['R1'])
    expect(JSON.parse(app.storage.getItem('landlordiq_local_backup')).data.expenses[0].id).toBe('L1')
    expect(state(app)).toBe('synced')
  })

  it('does nothing when there is no conflict to resolve', async () => {
    const app = await startConnected()
    await app.sync.resolveConflict('mine')
    expect(state(app)).toBe('synced')
  })
})

describe('uploading local changes', () => {
  it('marks the change as unsynced, then uploads it after a short pause', async () => {
    const app = await startConnected()
    edit(app, 'E1', 'E2')
    expect(state(app)).toBe('unsynced')
    expect(app.store.getMeta().dirty).toBe(true)
    await app.settle()
    expect(remoteIds(app)).toEqual(['E1']) // not yet: the upload waits 1.5 s
    await vi.advanceTimersByTimeAsync(1500)
    await app.settle()
    expect(remoteIds(app)).toEqual(['E1', 'E2'])
  })

  it('uploads once for a burst of edits', async () => {
    const app = await startConnected()
    edit(app, 'E1', 'E2')
    await vi.advanceTimersByTimeAsync(500)
    edit(app, 'E1', 'E2', 'E3')
    await vi.advanceTimersByTimeAsync(1000)
    expect(app.drive.uploads()).toHaveLength(0) // 1000 ms after the last edit: still waiting
    await vi.advanceTimersByTimeAsync(500)
    await app.settle()
    expect(app.drive.uploads()).toHaveLength(1)
    expect(remoteIds(app)).toEqual(['E1', 'E2', 'E3'])
    expect(state(app)).toBe('synced')
    expect(app.store.getMeta().dirty).toBe(false)
  })

  it('flush uploads right away', async () => {
    const app = await startConnected()
    edit(app, 'E1', 'E2')
    await app.sync.flush()
    expect(remoteIds(app)).toEqual(['E1', 'E2'])
  })

  it('uploads when the tab is hidden', async () => {
    const app = await startConnected()
    edit(app, 'E1', 'E2')
    app.doc.visibilityState = 'hidden'
    app.doc.fire('visibilitychange')
    await app.settle()
    expect(remoteIds(app)).toEqual(['E1', 'E2'])
  })

  it('does not track edits while disconnected', async () => {
    const app = await start()
    app.store.setData('expenses', [expense('E1')])
    await app.settle()
    expect(app.store.getMeta().dirty).toBe(false)
    expect(app.drive.requests).toHaveLength(0)
  })

  it('does not mark this device dirty when Drive data arrives', async () => {
    const app = await startConnected()
    app.drive.setRemote({ expenses: [expense('E1'), expense('R2')] })
    app.doc.fire('visibilitychange')
    await app.settle()
    expect(app.store.getMeta().dirty).toBe(false)
    expect(app.drive.uploads()).toHaveLength(0)
  })
})

describe('when Drive is unreachable or refuses', () => {
  const isUpload = (r) => r.method === 'PATCH' && r.path.startsWith('/upload/')

  it('keeps the edit, shows offline and uploads once the network returns', async () => {
    const app = await startConnected()
    app.drive.failNext('network', isUpload)
    edit(app, 'E1', 'E2')
    await app.sync.flush()
    expect(state(app)).toBe('offline')
    expect(app.store.getMeta().dirty).toBe(true)
    expect(localIds(app)).toEqual(['E1', 'E2'])
    app.win.fire('online')
    await app.settle()
    await app.sync.flush()
    expect(remoteIds(app)).toEqual(['E1', 'E2'])
    expect(state(app)).toBe('synced')
  })

  it('asks to sign in again after a 401, and the next tap reconnects and uploads', async () => {
    const app = await startConnected()
    app.drive.failNext(401, isUpload)
    edit(app, 'E1', 'E2')
    await app.sync.flush()
    expect(state(app)).toBe('needs-auth')
    app.doc.fire('click')
    await app.settle()
    expect(remoteIds(app)).toEqual(['E1', 'E2'])
    expect(state(app)).toBe('synced')
  })

  it('reports a Google Cloud setup problem on a 403', async () => {
    const app = await startConnected()
    app.drive.failNext(403, isUpload)
    edit(app, 'E1', 'E2')
    await app.sync.flush()
    expect(state(app)).toBe('error')
    expect(app.sync.getStatus().detail).toContain('403')
    expect(app.store.getMeta().dirty).toBe(true)
  })

  it('shows an error for any other failure and keeps the local data', async () => {
    const app = await startConnected()
    app.drive.failNext(500, isUpload)
    edit(app, 'E1', 'E2')
    await app.sync.flush()
    expect(state(app)).toBe('error')
    expect(localIds(app)).toEqual(['E1', 'E2'])
  })
})

describe('edits made while an upload is running', () => {
  /** Makes one extra edit at the moment the first matching upload request is sent. */
  function editDuringUpload(app, isUpload, ...ids) {
    const real = app.drive.fetch
    let done = false
    vi.stubGlobal('fetch', async (url, options) => {
      const request = { method: options?.method ?? 'GET', url: String(url), body: String(options?.body ?? '') }
      if (!done && isUpload(request)) {
        done = true
        app.store.setData('expenses', ids.map((id) => expense(id)))
      }
      return real(url, options)
    })
  }

  it('uploads the edit afterwards when it is made while the data file is first created', async () => {
    const app = await start()
    app.store.setData('expenses', [expense('E1')])
    editDuringUpload(app, (r) => r.method === 'POST' && r.body.includes('"name":"landlordiq-data.json"'), 'E1', 'E2')
    await app.sync.connect()
    await vi.advanceTimersByTimeAsync(1500)
    await app.settle()
    expect(remoteIds(app)).toEqual(['E1', 'E2'])
    expect(app.store.getMeta().dirty).toBe(false)
  })

  it('uploads the edit afterwards when it is made while pending changes are sent after a reload', async () => {
    const app = await startConnected()
    edit(app, 'E1', 'E2') // page closed before this was uploaded
    const page = await freshDrive({ storage: app.storage, drive: app.drive })
    editDuringUpload(page, (r) => r.method === 'PATCH' && r.url.includes('/upload/'), 'E1', 'E2', 'E3')
    page.sync.initDriveSync()
    await page.settle()
    await vi.advanceTimersByTimeAsync(1500)
    await page.settle()
    expect(remoteIds(page)).toEqual(['E1', 'E2', 'E3'])
  })

  it('does not lose the edit when the page is reloaded before it is uploaded', async () => {
    const app = await start()
    app.store.setData('expenses', [expense('E1')])
    editDuringUpload(app, (r) => r.method === 'POST' && r.body.includes('"name":"landlordiq-data.json"'), 'E1', 'E2')
    await app.sync.connect()
    await app.settle() // page closed here, before the 1.5 s upload timer
    const page = await freshDrive({ storage: app.storage, drive: app.drive })
    page.sync.initDriveSync()
    await page.settle()
    expect(localIds(page)).toEqual(['E1', 'E2'])
    expect(remoteIds(page)).toEqual(['E1', 'E2'])
  })
})

describe('changes made on another device', () => {
  it('pulls them on the next check, only when Drive really changed', async () => {
    const app = await startConnected()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(app.drive.downloads()).toHaveLength(0) // nothing changed: no download

    app.drive.dataFile().version += 1 // Drive bumps versions for reasons that are not edits
    await vi.advanceTimersByTimeAsync(30_000)
    expect(app.drive.downloads()).toHaveLength(0)

    app.drive.setRemote({ expenses: [expense('E1'), expense('R2')] })
    await vi.advanceTimersByTimeAsync(30_000)
    await app.settle()
    expect(localIds(app)).toEqual(['E1', 'R2'])
    expect(state(app)).toBe('synced')
  })

  it('does not check while the tab is hidden, and checks when it comes back', async () => {
    const app = await startConnected()
    app.drive.setRemote({ expenses: [expense('R2')] })
    app.doc.visibilityState = 'hidden'
    await vi.advanceTimersByTimeAsync(30_000)
    expect(localIds(app)).toEqual(['E1'])
    app.doc.visibilityState = 'visible'
    app.doc.fire('visibilitychange')
    await app.settle()
    expect(localIds(app)).toEqual(['R2'])
  })

  it('keeps a safety copy when it replaces local data', async () => {
    const app = await startConnected()
    app.drive.setRemote({ expenses: [expense('R2')] })
    app.doc.fire('visibilitychange')
    await app.settle()
    // The pull replaces data on a device with nothing waiting to upload, so Drive wins and the old copy is saved
    expect(JSON.parse(app.storage.getItem('landlordiq_local_backup')).data.expenses[0].id).toBe('E1')
  })
})

describe('merging when both sides changed', () => {
  it('combines different edits and uploads the result (upload path)', async () => {
    const app = await startConnected([expense('E1')])
    edit(app, 'E1', 'L2')
    app.drive.setRemote({ expenses: [expense('E1'), expense('R3')] })
    await app.sync.flush()
    await app.settle()
    expect(localIds(app)).toEqual(['E1', 'L2', 'R3'])
    expect(remoteIds(app)).toEqual(['E1', 'L2', 'R3'])
    expect(state(app)).toBe('synced')
    expect(JSON.parse(app.storage.getItem('landlordiq_local_backup')).data.expenses.map((e) => e.id).sort()).toEqual(['E1', 'L2'])
  })

  it('combines them when the check happens first (pull path)', async () => {
    const app = await startConnected([expense('E1')])
    edit(app, 'E1', 'L2')
    app.drive.setRemote({ expenses: [expense('E1'), expense('R3')] })
    app.doc.fire('visibilitychange')
    await app.settle()
    expect(remoteIds(app)).toEqual(['E1', 'L2', 'R3'])
    expect(localIds(app)).toEqual(['E1', 'L2', 'R3'])
  })

  it('keeps this device’s value when both changed the same field', async () => {
    const app = await startConnected([expense('E1', 100)])
    app.store.setData('expenses', [expense('E1', 111)])
    app.drive.setRemote({ expenses: [expense('E1', 222)] })
    await app.sync.flush()
    expect(app.drive.remoteData().expenses[0].amount).toBe(111)
    expect(app.store.getData('expenses')[0].amount).toBe(111)
  })

  it('does not upload when the merge adds nothing to Drive', async () => {
    const app = await startConnected([expense('E1')])
    app.store.setData('expenses', [expense('E1'), expense('R2')]) // local change that Drive already has
    app.drive.setRemote({ expenses: [expense('E1'), expense('R2')] })
    await app.sync.flush()
    expect(app.drive.uploads()).toHaveLength(0)
    expect(state(app)).toBe('synced')
  })

  it('starts over when Drive changes again during the merge', async () => {
    const app = await startConnected([expense('E1')])
    edit(app, 'E1', 'L2')
    app.drive.setRemote({ expenses: [expense('E1'), expense('R3')] })
    let first = true
    const real = app.drive.fetch
    // Sneak in a second remote edit right after the merge has downloaded the first one
    vi.stubGlobal('fetch', async (url, options) => {
      const response = await real(url, options)
      if (first && String(url).includes('alt=media')) {
        first = false
        app.drive.setRemote({ expenses: [expense('E1'), expense('R3'), expense('R4')] })
      }
      return response
    })
    await app.sync.flush()
    expect(remoteIds(app)).toEqual(['E1', 'L2', 'R3', 'R4'])
  })

  it('recreates the data file when someone deleted it', async () => {
    const app = await startConnected([expense('E1')])
    app.drive.trashDataFile()
    edit(app, 'E1', 'E2')
    await app.sync.flush()
    await app.settle()
    expect(remoteIds(app)).toEqual(['E1', 'E2'])
    expect(state(app)).toBe('synced')
  })
})

describe('shared files', () => {
  async function shared(localExpenses = []) {
    const drive = (await freshDrive()).drive
    const file = drive.add({
      name: 'landlordiq-data.json',
      parents: ['somebody-elses-folder'],
      content: JSON.stringify({ data: { expenses: [expense('S1')] } }),
    })
    const app = await start({ drive, apiKey: 'key' })
    if (localExpenses.length) app.store.setData('expenses', localExpenses)
    app.picked.id = file.id
    return app
  }

  it('does nothing without an API key', async () => {
    const app = await start()
    await app.sync.openSharedFile()
    expect(app.token.prompts).toEqual([])
  })

  it('loads the shared file on an empty device, leaves it where its owner put it and writes no backups', async () => {
    const app = await shared()
    await app.sync.openSharedFile()
    await app.settle()
    expect(localIds(app)).toEqual(['S1'])
    expect(app.store.getMeta()).toMatchObject({ connected: true, shared: true })
    expect(app.drive.dataFile().parents).toEqual(['somebody-elses-folder'])
    expect(app.drive.backups()).toHaveLength(0)
    expect(state(app)).toBe('synced')
  })

  it('asks which copy to keep when the device already has different data', async () => {
    const app = await shared([expense('L1')])
    await app.sync.openSharedFile()
    await app.settle()
    expect(state(app)).toBe('conflict')
    await app.sync.resolveConflict('drive')
    expect(localIds(app)).toEqual(['S1'])
  })

  it('goes back to what it was when the picker is cancelled', async () => {
    const app = await shared()
    app.picked.id = null
    await app.sync.openSharedFile()
    expect(state(app)).toBe('disconnected')
    expect(app.store.getMeta().connected).toBe(false)
  })

  it('reports a shared file that was deleted instead of creating a new one', async () => {
    const app = await shared()
    await app.sync.openSharedFile()
    await app.settle()
    app.drive.trashDataFile()
    edit(app, 'S1', 'L2')
    await app.sync.flush()
    expect(state(app)).toBe('error')
    expect(app.sync.getStatus().detail).toContain("can't be opened any more")
    expect([...app.drive.files.values()].filter((f) => f.name === 'landlordiq-data.json' && !f.trashed)).toHaveLength(0)
  })
})

describe('disconnecting', () => {
  it('revokes access and forgets Drive but keeps both copies of the data', async () => {
    const app = await startConnected()
    await app.sync.disconnect()
    expect(state(app)).toBe('disconnected')
    expect(app.token.revoked).toHaveLength(1)
    expect(app.store.getMeta()).toMatchObject({ connected: false, fileId: null, dirty: false, shared: false, loginHint: null })
    expect(app.store.getBase()).toBeNull()
    expect(localIds(app)).toEqual(['E1'])
    expect(remoteIds(app)).toEqual(['E1'])
    edit(app, 'E1', 'E2')
    await app.settle()
    expect(app.drive.uploads()).toHaveLength(0)
  })

  it('cancels an upload that was waiting', async () => {
    const app = await startConnected()
    edit(app, 'E1', 'E2')
    await app.sync.disconnect()
    await vi.advanceTimersByTimeAsync(5000)
    expect(app.drive.uploads()).toHaveLength(0)
  })
})

describe('reloading the page', () => {
  async function reload(app, options = {}) {
    const page = await freshDrive({ storage: app.storage, drive: app.drive, ...options })
    page.sync.initDriveSync()
    await page.settle()
    return page
  }

  it('signs in quietly and stays in sync', async () => {
    const app = await startConnected()
    const page = await reload(app)
    expect(page.token.prompts).toEqual(['none'])
    expect(state(page)).toBe('synced')
  })

  it('uploads edits that were not sent before the page closed', async () => {
    const app = await startConnected()
    edit(app, 'E1', 'E2') // page closed before the upload timer fired
    const page = await reload(app)
    expect(remoteIds(page)).toEqual(['E1', 'E2'])
    expect(state(page)).toBe('synced')
  })

  it('loads changes made elsewhere while the page was closed', async () => {
    const app = await startConnected()
    app.drive.setRemote({ expenses: [expense('E1'), expense('R2')] })
    const page = await reload(app)
    expect(localIds(page)).toEqual(['E1', 'R2'])
  })

  it('merges when both sides changed while the page was closed', async () => {
    const app = await startConnected()
    edit(app, 'E1', 'L2')
    app.drive.setRemote({ expenses: [expense('E1'), expense('R3')] })
    const page = await reload(app)
    expect(localIds(page)).toEqual(['E1', 'L2', 'R3'])
    expect(remoteIds(page)).toEqual(['E1', 'L2', 'R3'])
  })

  it('asks to sign in when quiet sign-in is refused, then reconnects on the next tap', async () => {
    const app = await startConnected()
    const page = await reload(app, { auth: 'error' })
    expect(state(page)).toBe('needs-auth')
    expect(page.store.getMeta().connected).toBe(true)
    page.token.mode = 'ok'
    page.doc.fire('click')
    await page.settle()
    expect(state(page)).toBe('synced')
  })
})
