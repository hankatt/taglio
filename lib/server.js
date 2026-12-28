// The local server behind `taglio watch`. It runs from the root of your
// project and:
//
// - answers /health, so the page's pencil shows it's connected, and to which
//   project;
// - takes notes from the page (POST /notes) and saves each one in .taglio/:
//   the note and its details as JSON, the slice as a PNG and the whole
//   screen as a JPEG, with the checkout's branch and commit added;
// - answers the page's questions about where each note is (GET /status),
//   from the status files `taglio status` writes;
// - serves the overlay as a script (/overlay.js), for pages that don't
//   bundle it, like plain HTML or a bookmarklet.
//
// It only listens on this machine (127.0.0.1) and only takes notes from
// localhost and the origins listed in .taglio/config.json, since a note
// becomes an instruction to Claude and no other website should be able to
// send one. No dependencies beyond Node 18.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const OVERLAY = path.join(HERE, '..', 'client', 'overlay.js')
const require = createRequire(import.meta.url)
export const VERSION = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'package.json'), 'utf8')).version
const LIMIT = 40 * 1024 * 1024

// The version of the note's format, in each note as `format`. It goes up when
// a field changes meaning or goes away, not when one is added. See
// docs/note-format.md.
export const FORMAT = 1

export const notesDir = (root) => path.join(root, '.taglio')

// The project's name, for the pencil to show: package.json's name, or the
// folder's.
export function projectName(root) {
  try {
    const name = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).name
    if (name) return name
  } catch {}
  return path.basename(root)
}

// A note as it was saved, for anything that needs more than the summary carries.
export function readNote(root, id) {
  try {
    return JSON.parse(fs.readFileSync(path.join(notesDir(root), `${id}.json`), 'utf8'))
  } catch {
    return null
  }
}

function extraOrigins(dir) {
  try {
    const config = JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'))
    return Array.isArray(config.origins) ? config.origins : []
  } catch {
    return []
  }
}

// Localhost on any port always may send notes; more can be listed in
// .taglio/config.json, like a staging site used with the bookmarklet.
export function allowed(origin, dir) {
  if (!origin) return false
  try {
    const { hostname } = new URL(origin)
    if (['localhost', '127.0.0.1', '[::1]'].includes(hostname) || hostname.endsWith('.localhost')) return true
  } catch {
    return false
  }
  return extraOrigins(dir).includes(origin)
}

const readBody = (req) =>
  new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      // Read to its end but not kept, so the page gets an answer. A dropped
      // connection looks like no terminal, and it would send the note again.
      if (size > LIMIT * 5) req.destroy()
      else if (size > LIMIT) chunks.length = 0
      else chunks.push(chunk)
    })
    req.on('end', () => (size > LIMIT ? reject(new Error('Note too large')) : resolve(Buffer.concat(chunks).toString('utf8'))))
    req.on('error', reject)
  })

// Notes saved but never given a status, oldest first, so a watch that
// starts again picks up what the last one missed.
export function unhandled(root) {
  const dir = notesDir(root)
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir)
    .filter((f) => /^[\w-]+\.json$/.test(f) && !f.endsWith('.status.json') && f !== 'config.json')
    .map((f) => f.slice(0, -'.json'.length))
    .filter((id) => !fs.existsSync(path.join(dir, `${id}.status.json`)))
    .sort()
    .map((id) => summary(root, JSON.parse(fs.readFileSync(path.join(dir, `${id}.json`), 'utf8'))))
}

// What the terminal gets for each note: enough to start, and the path to
// the full details.
export const summary = (root, record) => ({
  id: record.id,
  note: record.note,
  ...(record.platform && { platform: record.platform, screen: record.screen }),
  url: record.url,
  ...(record.styleChanges && { styleChanges: record.styleChanges.length }),
  ...(record.annotation && { annotation: record.annotation }),
  json: path.join(notesDir(root), `${record.id}.json`),
  image: record.image,
  screenshot: record.screenshot || null
})

// The checkout the note was made in: its remote, branch and commit, and how
// many files have changes that aren't committed, so whoever reads the note
// can start from the code that was running. Any user name or token in the
// remote's URL is left out. Null outside a git repository.
export function gitInfo(root) {
  const git = (...args) =>
    execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  try {
    const commit = git('rev-parse', 'HEAD')
    let remote = null
    try {
      remote = git('remote', 'get-url', 'origin').replace(/^(\w+:\/\/)[^@/]+@/, '$1') || null
    } catch {}
    const branch = git('rev-parse', '--abbrev-ref', 'HEAD')
    const changed = git('status', '--porcelain').split('\n').filter(Boolean).length
    return { remote, branch: branch === 'HEAD' ? null : branch, commit, changed }
  } catch {
    return null
  }
}

// Writes a data URL's picture to `file` without its extension, and returns
// the path, or null when it isn't a PNG or JPEG.
function writeImage(dataUrl, file) {
  const match = typeof dataUrl === 'string' && /^data:image\/(png|jpeg);base64,/.exec(dataUrl)
  if (!match) return null
  const out = `${file}.${match[1] === 'jpeg' ? 'jpg' : 'png'}`
  fs.writeFileSync(out, Buffer.from(dataUrl.slice(match[0].length), 'base64'))
  return out
}

// A source file the page names by its full path on this machine becomes a
// path from the project's root, as it is in the code.
function relativeFiles(root, elements) {
  if (!Array.isArray(elements)) return elements
  return elements.map((element) => {
    const file = element && element.component && element.component.file
    if (typeof file !== 'string' || !path.isAbsolute(file) || !file.startsWith(root + path.sep)) return element
    return { ...element, component: { ...element.component, file: path.relative(root, file) } }
  })
}

// The same for the stylesheets changed in the inspector.
function relativeSheets(root, edits) {
  return edits.map((edit) =>
    typeof edit?.file === 'string' && edit.file.startsWith(root + path.sep) ? { ...edit, file: path.relative(root, edit.file) } : edit
  )
}

// Saves a note in .taglio/: its details as JSON, its slice as a PNG and the
// whole screen as a JPEG. Notes from an iOS app bring their own id, and so do
// notes from the web, as `key`. One without gets an id here.
export function saveNote(root, body, { origin, id } = {}) {
  const dir = notesDir(root)
  fs.mkdirSync(dir, { recursive: true })
  id = /^[\w-]+$/.test(id || '') ? id : new Date().toISOString().replace(/[:.]/g, '-')
  const image = writeImage(body.png, path.join(dir, id))
  const screenshot = writeImage(body.screenshot, path.join(dir, `${id}.screen`))
  const rest = { ...body }
  delete rest.png
  delete rest.screenshot
  delete rest.key
  const record = {
    format: FORMAT,
    ...rest,
    id,
    origin,
    elements: relativeFiles(root, rest.elements),
    ...(Array.isArray(rest.styleChanges) && { styleChanges: relativeSheets(root, rest.styleChanges) }),
    git: gitInfo(root),
    image,
    screenshot
  }
  fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify(record, null, 2))
  return summary(root, record)
}

export function createServer({ root, port, onNote = () => {}, onCancel = () => {} }) {
  const dir = notesDir(root)
  const project = projectName(root)

  const json = (res, status, body) => {
    res.statusCode = status
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('Cache-Control', 'no-store')
    const text = JSON.stringify(body)
    res.setHeader('Content-Length', Buffer.byteLength(text))
    res.end(text)
  }

  const script = (res, body) => {
    res.setHeader('Content-Type', 'text/javascript; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    // Scripts are safe to load from anywhere; only notes are guarded.
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.end(body)
  }

  return http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://localhost:${port}`)
    const origin = req.headers.origin
    // A native app, reaching the watch through a port forward like
    // `adb reverse`, sends no Origin and names itself in X-Taglio-Client. A web page can't do that: a browser always sends
    // Origin with a cross-site request, and a custom header makes it ask
    // first, which the server refuses for other sites.
    const native = !origin && Boolean(req.headers['x-taglio-client'])
    const may = native || allowed(origin, dir)
    if (allowed(origin, dir)) {
      res.setHeader('Access-Control-Allow-Origin', origin)
      res.setHeader('Vary', 'Origin')
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
      // Lets an https page reach this local server in Chrome.
      res.setHeader('Access-Control-Allow-Private-Network', 'true')
    }

    if (req.method === 'OPTIONS') {
      res.statusCode = allowed(origin, dir) ? 204 : 403
      res.end()
      return
    }

    if (req.method === 'GET' && url.pathname === '/health') {
      return json(res, 200, { ok: true, project, version: VERSION, root })
    }

    // The overlay for pages that load it as a script rather than bundling
    // it, with the screenshot library served from here too.
    if (req.method === 'GET' && url.pathname === '/overlay.js') {
      return script(res, `import { mount } from 'http://localhost:${port}/client/overlay.js'\nmount({ port: ${port} })\n`)
    }
    if (req.method === 'GET' && url.pathname === '/client/overlay.js') {
      return script(res, fs.readFileSync(OVERLAY, 'utf8').replace("from 'modern-screenshot'", "from './modern-screenshot.js'"))
    }
    if (req.method === 'GET' && (url.pathname === '/client/styles.js' || url.pathname === '/client/glass.js')) {
      return script(res, fs.readFileSync(path.join(HERE, '..', url.pathname), 'utf8'))
    }
    if (req.method === 'GET' && url.pathname === '/client/modern-screenshot.js') {
      return script(res, fs.readFileSync(require.resolve('modern-screenshot').replace(/index\.c?js$/, 'index.mjs'), 'utf8'))
    }

    if (req.method === 'GET' && url.pathname === '/status') {
      if (!may) return json(res, 403, { ok: false })
      const out = {}
      for (const id of (url.searchParams.get('ids') || '').split(',').filter((id) => /^[\w-]+$/.test(id))) {
        out[id] = readStatus(root, id)
      }
      return json(res, 200, out)
    }

    if (req.method === 'POST' && url.pathname === '/notes') {
      if (!may) return json(res, 403, { ok: false, error: `${origin || 'This page'} isn't allowed to send notes. Add it to .taglio/config.json.` })
      try {
        const body = JSON.parse(await readBody(req))
        // The page sends a note again when a reload kept it from hearing that
        // it had arrived. Only this shape, so a page can't name another file.
        const id = /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z-[a-z0-9]{4}$/.test(body.key) ? body.key : undefined
        if (id && fs.existsSync(path.join(dir, `${id}.json`))) return json(res, 200, { ok: true, id })
        const note = saveNote(root, body, { id, origin: origin || `${req.headers['x-taglio-client']} app` })
        onNote(note)
        return json(res, 200, { ok: true, id: note.id })
      } catch (error) {
        return json(res, 400, { ok: false, error: String(error.message || error) })
      }
    }

    // Calls off a note nobody has started. Answers with the state it's in
    // after, which is Claude's if that came first.
    if (req.method === 'POST' && url.pathname === '/cancel') {
      if (!may) return json(res, 403, { ok: false })
      let id
      try {
        id = String(JSON.parse(await readBody(req)).id)
      } catch {
        return json(res, 400, { ok: false })
      }
      const file = path.join(dir, `${id}.json`)
      if (!/^[\w-]+$/.test(id) || id === 'config' || !fs.existsSync(file)) return json(res, 404, { ok: false, gone: true })
      try {
        const { note } = JSON.parse(fs.readFileSync(file, 'utf8'))
        if (createStatus(root, id, 'cancelled')) onCancel({ cancelled: id, note })
        return json(res, 200, readStatus(root, id))
      } catch (error) {
        return json(res, 500, { ok: false, error: String(error.message || error) })
      }
    }

    json(res, 404, { ok: false })
  })
}

export function readStatus(root, id) {
  try {
    return JSON.parse(fs.readFileSync(path.join(notesDir(root), `${id}.status.json`), 'utf8'))
  } catch {
    return { state: 'queued' }
  }
}

const statusText = (state, message) => JSON.stringify({ state, message: message || null, at: new Date().toISOString() })

// Gives a note its first status. False when it has one already. The file is
// linked into place whole, so of a cancel and a Processing at the same moment
// exactly one wins, and neither can be read half written.
function createStatus(root, id, state, message) {
  const file = path.join(notesDir(root), `${id}.status.json`)
  const draft = `${file}.${process.pid}`
  fs.writeFileSync(draft, statusText(state, message))
  try {
    fs.linkSync(draft, file)
    return true
  } catch (error) {
    if (error.code === 'EEXIST') return false
    // A volume without hard links, like exFAT. `wx` also makes only a new file.
    try {
      fs.writeFileSync(file, statusText(state, message), { flag: 'wx' })
      return true
    } catch (second) {
      if (second.code === 'EEXIST') return false
      throw second
    }
  } finally {
    fs.unlinkSync(draft)
  }
}

// Sets a note's status. False, and nothing changes, when it was cancelled.
export function setStatus(root, id, state, message) {
  fs.mkdirSync(notesDir(root), { recursive: true })
  if (createStatus(root, id, state, message)) return true
  if (readStatus(root, id).state === 'cancelled') return false
  fs.writeFileSync(path.join(notesDir(root), `${id}.status.json`), statusText(state, message))
  return true
}
