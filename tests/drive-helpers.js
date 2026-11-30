import { createHash } from 'node:crypto'
import { vi } from 'vitest'
import { TODAY, fakeStorage } from './helpers.js'

export const CLIENT_ID = '123456-test.apps.googleusercontent.com'
export const DATA_FILE = 'landlordiq-data.json'
export const BACKUP_PREFIX = 'landlordiq-backup-'

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const failure = (status, message) => json({ error: { message } }, status)

/**
 * An in-memory stand-in for the parts of the Google Drive v3 API that driveSync.js uses:
 * folders, listing by name/parent, metadata, download, multipart create, media update,
 * move, trash and delete. Every request is recorded in `requests`.
 */
export function createFakeDrive() {
  const files = new Map()
  const requests = []
  const rules = []
  let seq = 0
  const md5 = (text) => createHash('md5').update(text).digest('hex')

  function add({ name, mimeType = 'application/json', parents = ['root'], content = '', createdTime, trashed = false }) {
    seq += 1
    const file = {
      id: `F${seq}`,
      name,
      mimeType,
      parents: [...parents],
      content,
      version: 1,
      modified: seq,
      trashed,
      createdTime: createdTime ?? new Date().toISOString(),
    }
    files.set(file.id, file)
    return file
  }

  const publicMeta = (f) => ({
    id: f.id,
    name: f.name,
    version: String(f.version),
    md5Checksum: md5(f.content),
    trashed: f.trashed,
    parents: [...f.parents],
    createdTime: f.createdTime,
  })

  const list = (q) => {
    const name = /name = '([^']*)'/.exec(q)?.[1]
    const contains = /name contains '([^']*)'/.exec(q)?.[1]
    const mime = /mimeType = '([^']*)'/.exec(q)?.[1]
    const parent = /'([^']*)' in parents/.exec(q)?.[1]
    return [...files.values()].filter(
      (f) =>
        !f.trashed &&
        (name === undefined || f.name === name) &&
        (!contains || f.name.includes(contains)) &&
        (!mime || f.mimeType === mime) &&
        (!parent || f.parents.includes(parent)),
    )
  }

  /** Splits a multipart/related body into its metadata object and content text. */
  function parseMultipart(req) {
    const contentType = req.headers?.['Content-Type'] ?? ''
    const boundary = /boundary=(.+)$/.exec(contentType)[1]
    const [, metaPart, contentPart] = req.body.split(`--${boundary}`)
    const body = (part) => part.slice(part.indexOf('\r\n\r\n') + 4).replace(/\r\n$/, '')
    return { meta: JSON.parse(body(metaPart)), content: body(contentPart) }
  }

  function route(req) {
    const { method, path, query } = req
    if (path === '/drive/v3/about') return json({ user: { emailAddress: 'owner@example.com' } })

    if (path === '/drive/v3/files' && method === 'GET') {
      let found = list(query.get('q') ?? '')
      const order = query.get('orderBy') ?? ''
      if (order.startsWith('modifiedTime')) found = found.sort((a, b) => b.modified - a.modified)
      const size = Number(query.get('pageSize') ?? 100)
      return json({ files: found.slice(0, size).map(publicMeta) })
    }
    if (path === '/drive/v3/files' && method === 'POST') {
      const meta = JSON.parse(req.body)
      return json({ id: add({ name: meta.name, mimeType: meta.mimeType, parents: meta.parents }).id })
    }
    if (path === '/upload/drive/v3/files' && method === 'POST') {
      const { meta, content } = parseMultipart(req)
      return json(publicMeta(add({ ...meta, content })))
    }

    const media = /^\/upload\/drive\/v3\/files\/([^/]+)$/.exec(path)
    if (media && method === 'PATCH') {
      const file = files.get(media[1])
      if (!file) return failure(404, 'File not found')
      seq += 1
      Object.assign(file, { content: req.body, version: file.version + 1, modified: seq })
      return json(publicMeta(file))
    }

    const one = /^\/drive\/v3\/files\/([^/]+)$/.exec(path)
    if (one) {
      const file = files.get(one[1])
      if (!file) return failure(404, 'File not found')
      if (method === 'GET' && query.get('alt') === 'media') return new Response(file.content, { status: 200 })
      if (method === 'GET') return json(publicMeta(file))
      if (method === 'DELETE') {
        files.delete(file.id)
        return new Response(null, { status: 204 })
      }
      if (method === 'PATCH') {
        const body = req.body ? JSON.parse(req.body) : {}
        if (body.trashed) file.trashed = true
        const remove = (query.get('removeParents') ?? '').split(',').filter(Boolean)
        const addTo = query.get('addParents')
        if (addTo || remove.length) {
          file.parents = file.parents.filter((p) => !remove.includes(p))
          if (addTo) file.parents.push(addTo)
          file.version += 1 // a move bumps the version but not the content
        }
        return json(publicMeta(file))
      }
    }
    return failure(404, `Unhandled ${method} ${path}`)
  }

  async function fakeFetch(input, options = {}) {
    const url = new URL(String(input))
    const body = options.body == null ? '' : typeof options.body === 'string' ? options.body : await options.body.text()
    const req = {
      method: options.method ?? 'GET',
      url: String(input),
      path: url.pathname,
      query: url.searchParams,
      body,
      headers: options.headers ?? {},
    }
    requests.push(req)
    const rule = rules.find((r) => r.times > 0 && r.match(req))
    if (rule) {
      rule.times -= 1
      if (rule.how === 'network') throw new TypeError('Failed to fetch')
      return failure(rule.how, `Injected ${rule.how}`)
    }
    return route(req)
  }

  const wrapData = (data) => JSON.stringify({ app: 'landlordiq', schema: 1, savedAt: 'x', data })
  const named = (name) => [...files.values()].find((f) => f.name === name && !f.trashed)

  return {
    files,
    requests,
    fetch: fakeFetch,
    add,
    /** The synced data file, or undefined. */
    dataFile: () => named(DATA_FILE),
    /** The data stored in the synced data file. */
    remoteData: () => JSON.parse(named(DATA_FILE).content).data,
    /** Another device saves `data` to Drive (creates the file in the right folder if needed). */
    setRemote(data, parents) {
      const file = named(DATA_FILE)
      if (file) {
        seq += 1
        Object.assign(file, { content: wrapData(data), version: file.version + 1, modified: seq })
        return file
      }
      return add({ name: DATA_FILE, parents: parents ?? ['root'], content: wrapData(data) })
    },
    /** Another device (or the user) deletes the data file. */
    trashDataFile() {
      named(DATA_FILE).trashed = true
    },
    backups: () => [...files.values()].filter((f) => f.name.startsWith(BACKUP_PREFIX) && !f.trashed),
    /** "Colombia/Apartments"-style path of a file's folder. */
    folderPath(file) {
      const names = []
      let parent = file.parents[0]
      while (parent && parent !== 'root') {
        const folder = files.get(parent)
        names.unshift(folder.name)
        parent = folder.parents[0]
      }
      return names.join('/')
    },
    /** Makes the next `times` matching requests fail: how = 'network' or an HTTP status number. */
    failNext(how, match = () => true, times = 1) {
      rules.push({ how, match, times })
    },
    count: (match) => requests.filter(match).length,
    uploads: () => requests.filter((r) => r.method === 'PATCH' && r.path.startsWith('/upload/')),
    downloads: () => requests.filter((r) => r.query.get('alt') === 'media'),
  }
}

function makeDocument() {
  const listeners = {}
  return {
    visibilityState: 'visible',
    documentElement: {},
    head: { appendChild() {} },
    createElement: () => ({}),
    addEventListener: (type, fn) => (listeners[type] ??= new Set()).add(fn),
    removeEventListener: (type, fn) => listeners[type]?.delete(fn),
    fire: (type) => [...(listeners[type] ?? [])].forEach((fn) => fn()),
  }
}

/**
 * Loads driveSync.js against a fake Google (sign-in + Drive), a fake page and fake timers.
 * Pass the `storage` and `drive` of an earlier call to simulate reloading the page.
 *
 * @param {{ storage?: object, drive?: object, clientId?: string, apiKey?: string, auth?: 'ok'|'error'|'popup_closed', now?: string }} [options]
 */
export async function freshDrive({
  storage = fakeStorage(),
  drive = createFakeDrive(),
  clientId = CLIENT_ID,
  apiKey = '',
  auth = 'ok',
  now = TODAY,
} = {}) {
  vi.resetModules()
  vi.useRealTimers() // drops the timers of any earlier "page"
  vi.useFakeTimers()
  vi.setSystemTime(new Date(now))
  vi.stubEnv('VITE_GOOGLE_CLIENT_ID', clientId)
  vi.stubEnv('VITE_GOOGLE_API_KEY', apiKey)
  vi.spyOn(console, 'error').mockImplementation(() => {})

  const tokenState = { mode: auth, prompts: [], revoked: [] }
  const doc = makeDocument()
  const winListeners = {}
  const tab = { location: { href: '' }, close: vi.fn() }
  const picked = { id: null }

  const pickerBuilder = class {
    setAppId() { return this }
    setDeveloperKey() { return this }
    setOAuthToken() { return this }
    setTitle() { return this }
    addView() { return this }
    setCallback(cb) { this.cb = cb; return this }
    build() { return this }
    setVisible() {
      if (picked.id) this.cb({ action: 'picked', docs: [{ id: picked.id }] })
      else this.cb({ action: 'cancel' })
    }
  }
  const view = class {
    setMimeTypes() { return this }
    setOwnedByMe() { return this }
  }

  const win = {
    google: {
      accounts: {
        oauth2: {
          initTokenClient: (config) => ({
            requestAccessToken: ({ prompt }) => {
              tokenState.prompts.push(prompt)
              if (tokenState.mode === 'ok') config.callback({ access_token: `token-${tokenState.prompts.length}`, expires_in: 3600 })
              else if (tokenState.mode === 'error') config.callback({ error: 'interaction_required' })
              else config.error_callback({ type: 'popup_closed' })
            },
          }),
          revoke: (value) => tokenState.revoked.push(value),
        },
      },
      picker: {
        DocsView: view,
        ViewId: { DOCS: 'docs' },
        PickerBuilder: pickerBuilder,
        Response: { ACTION: 'action', DOCUMENTS: 'docs' },
        Action: { PICKED: 'picked', CANCEL: 'cancel' },
        Document: { ID: 'id' },
      },
    },
    addEventListener: (type, fn) => (winListeners[type] ??= new Set()).add(fn),
    fire: (type) => [...(winListeners[type] ?? [])].forEach((fn) => fn()),
    open: vi.fn(() => tab),
    location: { href: '' },
  }

  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('fetch', drive.fetch)
  vi.stubGlobal('document', doc)
  vi.stubGlobal('window', win)
  vi.stubGlobal('navigator', { onLine: true })

  const [sync, store, attachments] = await Promise.all([
    import('../src/data/driveSync.js'),
    import('../src/data/store.js'),
    import('../src/data/attachments.js'),
  ])
  /** Lets queued sync work and timers that are already due finish. */
  const settle = async () => {
    for (let i = 0; i < 6; i += 1) await vi.advanceTimersByTimeAsync(0)
  }
  return { sync, store, attachments, drive, storage, doc, win, tab, picked, token: tokenState, settle }
}

/** Restores real timers, globals and spies after a test. */
export function cleanupDrive() {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
}

export const expense = (id, amount = 1000, extra = {}) => ({ id, month: '2026-06', category: 'Plumbing', amount, note: '', ...extra })
