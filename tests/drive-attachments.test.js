import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanupDrive, expense, freshDrive } from './drive-helpers.js'

afterEach(cleanupDrive)

const file = (name, type, size = 100) => {
  const blob = new Blob([new Uint8Array(size)], { type })
  return Object.assign(blob, { name })
}

async function connected(options) {
  const app = await freshDrive(options)
  app.sync.initDriveSync()
  app.store.setData('expenses', [expense('E1')])
  await app.sync.connect()
  await app.settle()
  return app
}

describe('validateAttachment', () => {
  it('accepts photos and PDFs and rejects everything else', async () => {
    const { attachments } = await freshDrive()
    expect(attachments.validateAttachment(file('a.pdf', 'application/pdf'))).toBe('')
    expect(attachments.validateAttachment(file('a.jpg', 'image/jpeg'))).toBe('')
    expect(attachments.validateAttachment(file('a.doc', 'application/msword'))).toMatch(/Only photos and PDF/)
    expect(attachments.validateAttachment(null)).toMatch(/Choose a file/)
  })

  it('limits PDFs to 10 MB, but lets photos through because they are shrunk first', async () => {
    const { attachments } = await freshDrive()
    const big = attachments.MAX_FILE_BYTES + 1
    expect(attachments.validateAttachment(file('a.pdf', 'application/pdf', big))).toMatch(/too large/)
    expect(attachments.validateAttachment(file('a.jpg', 'image/jpeg', big))).toBe('')
  })
})

describe('reference lists', () => {
  it('adds and removes references without changing the original list', async () => {
    const { attachments } = await freshDrive()
    const list = [{ id: 'a' }]
    const added = attachments.withAttachment(list, { id: 'b' })
    expect(added.map((r) => r.id)).toEqual(['a', 'b'])
    expect(list).toHaveLength(1)
    expect(attachments.withoutAttachment(added, 'a').map((r) => r.id)).toEqual(['b'])
    expect(attachments.withAttachment(undefined, { id: 'x' })).toHaveLength(1)
    expect(attachments.withoutAttachment(undefined, 'x')).toEqual([])
  })
})

describe('describeAttachmentError', () => {
  it('shows a known message and hides bare status codes', async () => {
    const { attachments } = await freshDrive()
    expect(attachments.describeAttachmentError(new Error('That file is too large (10 MB maximum).'))).toContain('too large')
    expect(attachments.describeAttachmentError(new Error('404'))).toBe('Could not reach Google Drive. Try again.')
    expect(attachments.describeAttachmentError(undefined)).toBe('Could not reach Google Drive. Try again.')
  })
})

describe('uploading', () => {
  it('puts the file in Colombia/Apartments/Contracts or /Receipts and returns a small reference', async () => {
    const app = await connected()
    const contract = await app.attachments.uploadFile(file('lease.pdf', 'application/pdf'), 'contracts')
    const receipt = await app.attachments.uploadFile(file('bill.pdf', 'application/pdf'), 'receipts')
    expect(contract).toMatchObject({ name: 'lease.pdf', mimeType: 'application/pdf' })
    expect(Object.keys(contract).sort()).toEqual(['id', 'mimeType', 'name', 'uploadedAt'])
    expect(app.drive.folderPath(app.drive.files.get(contract.id))).toBe('Colombia/Apartments/Contracts')
    expect(app.drive.folderPath(app.drive.files.get(receipt.id))).toBe('Colombia/Apartments/Receipts')
  })

  it('keeps the file out of the synced data', async () => {
    const app = await connected()
    await app.attachments.uploadFile(file('lease.pdf', 'application/pdf'), 'contracts')
    expect(JSON.stringify(app.drive.remoteData())).not.toContain('lease.pdf')
  })

  it('creates each attachment folder once', async () => {
    const app = await connected()
    await app.attachments.uploadFile(file('a.pdf', 'application/pdf'), 'contracts')
    await app.attachments.uploadFile(file('b.pdf', 'application/pdf'), 'contracts')
    const contracts = [...app.drive.files.values()].filter((f) => f.name === 'Contracts')
    expect(contracts).toHaveLength(1)
  })

  it('rejects a bad file before touching Drive', async () => {
    const app = await connected()
    const before = app.drive.requests.length
    await expect(app.attachments.uploadFile(file('a.exe', 'application/octet-stream'), 'contracts')).rejects.toThrow(/Only photos/)
    expect(app.drive.requests.length).toBe(before)
  })

  it('refuses an unknown folder', async () => {
    const app = await connected()
    await expect(app.attachments.uploadFile(file('a.pdf', 'application/pdf'), 'photos')).rejects.toThrow(/Unknown attachment folder/)
  })

  it('asks to sign in again when Drive says the sign-in expired', async () => {
    const app = await connected()
    app.drive.failNext(401, (r) => r.method === 'POST' && r.path.startsWith('/upload/'))
    await expect(app.attachments.uploadFile(file('a.pdf', 'application/pdf'), 'contracts')).rejects.toThrow()
    expect(app.sync.getStatus().state).toBe('needs-auth')
  })
})

describe('is upload available', () => {
  it('is true only while connected, signed in and online', async () => {
    const app = await connected()
    expect(app.sync.isUploadAvailable()).toBe(true)
    vi.stubGlobal('navigator', { onLine: false })
    expect(app.sync.isUploadAvailable()).toBe(false)
    vi.stubGlobal('navigator', { onLine: true })
    await app.sync.disconnect()
    expect(app.sync.isUploadAvailable()).toBe(false)
  })

  it('is false before connecting', async () => {
    const app = await freshDrive()
    expect(app.sync.isUploadAvailable()).toBe(false)
  })
})

describe('trashing', () => {
  it('moves the file to the Drive trash', async () => {
    const app = await connected()
    const ref = await app.attachments.uploadFile(file('a.pdf', 'application/pdf'), 'contracts')
    await app.attachments.trashAttachment(ref.id)
    expect(app.drive.files.get(ref.id).trashed).toBe(true)
  })

  it('trashes every file of a list', async () => {
    const app = await connected()
    const a = await app.attachments.uploadFile(file('a.pdf', 'application/pdf'), 'contracts')
    const b = await app.attachments.uploadFile(file('b.pdf', 'application/pdf'), 'contracts')
    app.attachments.trashAttachments([a, b])
    await app.settle()
    expect([a, b].map((r) => app.drive.files.get(r.id).trashed)).toEqual([true, true])
  })

  it('does nothing when Drive is not available, and never throws', async () => {
    const app = await freshDrive()
    await expect(app.attachments.trashAttachment('anything')).resolves.toBeUndefined()
    expect(app.drive.requests).toHaveLength(0)
    const live = await connected()
    live.drive.failNext(500, (r) => r.method === 'PATCH' && r.query.get('fields') === 'id')
    await expect(live.attachments.trashAttachment('nope')).resolves.toBeUndefined()
  })
})

describe('opening', () => {
  it('opens a tab at once, then points it at the downloaded file', async () => {
    const app = await connected()
    const ref = await app.attachments.uploadFile(file('a.pdf', 'application/pdf'), 'contracts')
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:abc', revokeObjectURL: vi.fn() }))
    await app.attachments.openAttachment(ref.id)
    expect(app.win.open).toHaveBeenCalledWith('', '_blank')
    expect(app.tab.location.href).toBe('blob:abc')
  })

  it('closes the tab and reports the error when the download fails', async () => {
    const app = await connected()
    app.drive.failNext(404, (r) => r.query.get('alt') === 'media')
    await expect(app.attachments.openAttachment('missing')).rejects.toThrow()
    expect(app.tab.close).toHaveBeenCalled()
  })
})
