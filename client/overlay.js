// The taglio overlay: a pencil in the page's bottom left corner. Press it, or
// Alt+Shift+S, drag round what you mean (or click one element), type a note
// and press Enter or Send. Esc cancels. It sends the note to `taglio watch`
// in your terminal, which saves it and hands it to Claude Code, with:
//
// - a PNG of the slice, and a JPEG of the whole window with the slice marked;
// - the elements under the slice, with their text, classes, key styles and,
//   in a development build of React, Vue or Svelte, the component and file;
// - the URL, the window's size and settings (color scheme, language);
// - errors and failed requests the page had before the slice.
//
// The tray beside the pencil shows each note's status: Sent, Processing, Done.
//
// CSS changed in the browser's inspector is counted in a badge on the pencil,
// which bumps with each change, and has a Send button in the tray. It goes as
// a note of its own (styles.js).
//
// A dot on the pencil shows whether a terminal is connected. Notes sent while
// none is wait in the browser (IndexedDB, so a reload keeps them) and go as
// soon as one connects.
//
// Plain DOM rather than React, so it works with any framework and can't
// disturb the page's own rendering.

import { domToPng } from 'modern-screenshot'
import { arrive, glass, leave, settle, tinted } from './glass.js'
import { count, createStyleWatch } from './styles.js'

const BLUE = '#0a84ff'
const MAGENTA = '#f0f'
const Z = 2147483000
const FONT = '-apple-system, system-ui, sans-serif'

let SERVER = 'http://localhost:4519'
let KEY = 'taglio:4519'

const css = (el, styles) => Object.assign(el.style, styles)

const make = (tag, styles, parent = document.body) => {
  const el = document.createElement(tag)
  el.dataset.taglio = ''
  css(el, styles)
  parent.appendChild(el)
  return el
}

// A short selector for an element: its tag, id and classes, and the same
// for up to three ancestors, so it can be found in the code.
function describe(el) {
  const part = (node) =>
    node.tagName.toLowerCase() +
    (node.id ? `#${node.id}` : '') +
    [...node.classList].slice(0, 4).map((c) => `.${c}`).join('')
  const path = []
  let node = el
  while (node && node !== document.body && path.length < 4) {
    path.unshift(part(node))
    node = node.parentElement
  }
  return path.join(' > ')
}

function details(el) {
  const s = getComputedStyle(el)
  const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ').replace(/\s+/g, ' ').trim()
  let found = null
  try {
    found = component(el)
  } catch {}
  return {
    selector: describe(el),
    text: (own || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120),
    ...(found && { component: found }),
    style: {
      font: `${s.fontWeight} ${s.fontSize}/${s.lineHeight} ${s.fontFamily}`,
      color: s.color,
      background: s.backgroundColor,
      margin: s.margin,
      padding: s.padding,
      opacity: s.opacity
    }
  }
}

// The component that rendered an element, where a development build of the
// framework records it: `names` has the component and up to three around
// it, innermost first, and `file` the source file that has the element.
// React 18 and older, Vue and Svelte also give the `line`. Null for plain
// HTML and production builds.
function component(el) {
  const fiber = Object.keys(el).find((key) => key.startsWith('__reactFiber$') || key.startsWith('__reactInternalInstance$'))
  if (fiber) return reactComponent(el[fiber])
  for (let node = el; node; node = node.parentElement) {
    if (node.__vueParentComponent) return vueComponent(node.__vueParentComponent, (i) => i.type, (i) => i.parent)
    if (node.__vue__) return vueComponent(node.__vue__, (vm) => vm.$options, (vm) => vm.$parent)
    if (node.__svelte_meta && node.__svelte_meta.loc) {
      const { file, line } = node.__svelte_meta.loc
      return { names: [file.split('/').pop().replace(/\.svelte$/, '')], file, line }
    }
  }
  return null
}

const typeName = (type) => (type && (type.displayName || type.name || typeName(type.render) || typeName(type.type))) || null

function reactComponent(fiber) {
  const names = []
  let source = null
  for (let f = fiber; f && names.length < 4; f = f.return) {
    if (!source) source = reactSource(f)
    const name = f.type && typeof f.type !== 'string' ? typeName(f.type) : null
    if (name && names[names.length - 1] !== name) names.push(name)
  }
  return names.length || source ? { names, ...source } : null
}

// React 18 and older keep the JSX's file and line on each element. React 19
// keeps the stack where the JSX ran instead, whose first frame outside the
// libraries names the file, though not reliably the line, since the dev
// server may have rewritten the code.
function reactSource(fiber) {
  const old = fiber._debugSource
  if (old && old.fileName) return { file: old.fileName, line: old.lineNumber }
  const stack = fiber._debugStack && fiber._debugStack.stack
  if (typeof stack !== 'string') return null
  for (const line of stack.split('\n')) {
    const match = /((?:https?|webpack-internal):\/\/[^\s()]+?):\d+:\d+\)?$/.exec(line.trim())
    if (!match) continue
    const file = sourceFile(match[1])
    if (file) return { file }
  }
  return null
}

// A file the dev server serves as it is in the project, like Vite's
// /src/App.jsx or webpack's ./app/page.tsx, rather than a bundle.
function sourceFile(address) {
  if (address.startsWith('webpack-internal:')) {
    const at = address.indexOf('/./')
    return at === -1 || address.includes('node_modules') ? null : address.slice(at + 3)
  }
  let file
  try {
    file = decodeURIComponent(new URL(address).pathname)
  } catch {
    return null
  }
  if (/\/(node_modules|@vite|@react-refresh|_next|static|assets)\//.test(file) || !/\.(jsx?|tsx?|mjs|vue|svelte)$/.test(file)) return null
  return file.slice(1)
}

function vueComponent(start, options, parent) {
  const names = []
  let file = null
  for (let item = start; item && names.length < 4; item = parent(item)) {
    const o = options(item) || {}
    const name = o.name || o.__name || (o.__file && o.__file.split('/').pop().replace(/\.vue$/, ''))
    if (name && names[names.length - 1] !== name) names.push(name)
    if (!file && o.__file) file = o.__file
  }
  return names.length || file ? { names, ...(file && { file }) } : null
}

// The window's settings that change how a page looks.
function environment() {
  const media = (query) => window.matchMedia(query).matches
  return {
    colorScheme: media('(prefers-color-scheme: dark)') ? 'dark' : 'light',
    reducedMotion: media('(prefers-reduced-motion: reduce)'),
    language: navigator.language,
    pixelRatio: window.devicePixelRatio || 1,
    browser: navigator.userAgent
  }
}

// An address without its query or hash, which may hold tokens, and without
// the origin when it's the page's own.
function shortUrl(address) {
  try {
    const url = new URL(address, window.location.href)
    return (url.origin === window.location.origin ? '' : url.origin) + url.pathname
  } catch {
    return String(address).split(/[?#]/)[0]
  }
}

const clip = (text, length = 300) => {
  const value = String(text == null ? '' : text)
  return value.length > length ? `${value.slice(0, length)}…` : value
}

// Errors and failed requests the page had before a slice, which often explain
// what's on screen. Errors count from when the overlay starts. Requests come
// from the browser's own timing records, which reach back to the page's load
// without wrapping fetch, so the page's code and its network log stay as they
// are. Only browsers that record response statuses (Chrome, Edge, Firefox)
// report failed ones; a request to another site that doesn't allow it shows
// no status and is left out. The last 20 of each are kept.
const errors = []
const failures = []
const keep = (list, entry) => {
  list.push(entry)
  if (list.length > 20) list.shift()
}

function listen() {
  window.addEventListener('error', (event) => {
    const target = event.target
    if (target && target !== window && target.closest?.('[data-taglio]')) return
    if (target && target !== window && (target.src || target.href)) {
      keep(errors, { at: Date.now(), kind: 'resource', message: `Couldn't load ${target.tagName.toLowerCase()} ${shortUrl(target.src || target.href)}` })
      return
    }
    keep(errors, {
      at: Date.now(),
      kind: 'error',
      message: clip(event.message || event.error),
      ...(event.filename && { source: `${shortUrl(event.filename)}:${event.lineno}:${event.colno}` }),
      ...(event.error && event.error.stack && { stack: clip(event.error.stack, 800) })
    })
  }, true)
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason
    keep(errors, {
      at: Date.now(),
      kind: 'rejection',
      message: clip(reason && reason.message ? `${reason.name || 'Error'}: ${reason.message}` : reason),
      ...(reason && reason.stack && { stack: clip(reason.stack, 800) })
    })
  })
  if (typeof PerformanceObserver === 'undefined') return
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (!(entry.responseStatus >= 400) || entry.name.startsWith(SERVER)) continue
        keep(failures, { at: performance.timeOrigin + entry.startTime, url: shortUrl(entry.name), status: entry.responseStatus, type: entry.initiatorType })
      }
    }).observe({ type: 'resource', buffered: true })
  } catch {}
}

// The kept errors and failures, each with how many seconds before `now` it
// happened.
const before = (list, now) => list.map(({ at, ...rest }) => ({ ...rest, secondsBefore: Math.max(0, Math.round((now - at) / 1000)) }))

// The elements under the slice: the topmost one at each point of a grid
// across it, then the controls, images and elements with their own text that
// lie wholly inside it, smallest first, which a grid can miss. No repeats.
function nodesIn(rect) {
  const found = []
  const add = (el) => {
    if (el && el !== document.documentElement && el !== document.body && !el.closest('[data-taglio]') && !found.includes(el)) found.push(el)
  }
  const steps = 6
  for (let i = 0; i <= steps; i++) {
    for (let j = 0; j <= steps; j++) {
      const x = rect.x + (rect.width * i) / steps
      const y = rect.y + (rect.height * j) / steps
      add(document.elementFromPoint(Math.min(x, window.innerWidth - 1), Math.min(y, window.innerHeight - 1)))
    }
  }
  const inside = []
  for (const el of container(rect).querySelectorAll('*')) {
    const r = el.getBoundingClientRect()
    if (!r.width || !r.height || r.left < rect.x - 1 || r.top < rect.y - 1 || r.right > rect.x + rect.width + 1 || r.bottom > rect.y + rect.height + 1) continue
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())
    if (own || el.matches('a, button, input, select, textarea, img, svg, video, [role]')) inside.push({ el, area: r.width * r.height })
    if (inside.length > 400) break
  }
  inside.sort((a, b) => a.area - b.area).forEach(({ el }) => add(el))
  return found
}

// The smallest element that covers the whole slice, found by starting at the
// element under the slice's center and climbing until it covers it, so the
// screenshot renders that rather than the whole page.
function container(rect) {
  const covers = (el) => {
    const r = el.getBoundingClientRect()
    return r.left <= rect.x + 1 && r.top <= rect.y + 1 && r.right >= rect.x + rect.width - 1 && r.bottom >= rect.y + rect.height - 1
  }
  let node = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2) || document.body
  while (node && node !== document.documentElement && !covers(node)) node = node.parentElement
  return node || document.documentElement
}

// Marks each element under `host` that lies wholly outside the slice (with
// a little room around it), without marking inside one already marked, and
// records its size. Returns the marked elements, to unmark afterwards.
const SKIP = 'data-taglio-skip'
function markOutside(host, rect) {
  const pad = 24
  const marked = []
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_ELEMENT)
  let node = walker.nextNode()
  while (node) {
    const r = node.getBoundingClientRect()
    const outside = r.right < rect.x - pad || r.left > rect.x + rect.width + pad || r.bottom < rect.y - pad || r.top > rect.y + rect.height + pad
    if (outside && (r.width || r.height) && !('taglio' in node.dataset)) {
      const inline = getComputedStyle(node).display === 'inline' ? 1 : 0
      node.setAttribute(SKIP, `${r.width},${r.height},${inline}`)
      marked.push(node)
      // Skip its children: they go with it.
      let next = walker.nextSibling()
      while (!next && walker.parentNode()) {
        if (walker.currentNode === host) break
        next = walker.nextSibling()
      }
      node = next
      continue
    }
    node = walker.nextNode()
  }
  return marked
}

// The copy of the page is drawn scrolled to the top and moved up by the
// scroll, so a fixed or sticky element would land where it sits unscrolled.
// This marks each one in the window with where it is on screen, for the copy
// to put it there: a fixed element by its position in the page, a sticky one
// by how far it has moved from its place in the flow, which is measured by
// unsticking it for a moment. Returns the marked elements, to unmark.
const PIN = 'data-taglio-pin'
function markPinned() {
  const marked = []
  for (const el of document.body.querySelectorAll('*')) {
    if (el.closest('[data-taglio]')) continue
    const position = getComputedStyle(el).position
    if (position !== 'fixed' && position !== 'sticky') continue
    const r = el.getBoundingClientRect()
    if (!r.width || !r.height || r.bottom < 0 || r.top > window.innerHeight) continue
    if (position === 'fixed') {
      el.setAttribute(PIN, `fixed,${r.left + window.scrollX},${r.top + window.scrollY},${r.width},${r.height}`)
    } else {
      const inline = el.style.getPropertyValue('position')
      const priority = el.style.getPropertyPriority('position')
      el.style.setProperty('position', 'static', 'important')
      const flow = el.getBoundingClientRect()
      el.style.setProperty('position', inline, priority)
      if (!inline) el.style.removeProperty('position')
      el.setAttribute(PIN, `sticky,${r.left - flow.left},${r.top - flow.top}`)
    }
    marked.push(el)
    if (marked.length > 50) break
  }
  return marked
}

function pin(clone) {
  const [kind, ...numbers] = clone.getAttribute(PIN).split(',')
  const [x, y, width, height] = numbers.map(Number)
  const set = (name, value) => clone.style.setProperty(name, value, 'important')
  if (kind === 'fixed') {
    // Still fixed: in the copy, the moved root is what it's fixed to.
    set('position', 'fixed')
    set('left', `${x}px`)
    set('top', `${y}px`)
    set('right', 'auto')
    set('bottom', 'auto')
    set('width', `${width}px`)
    set('height', `${height}px`)
    set('margin', '0')
    set('transform', 'none')
    set('box-sizing', 'border-box')
  } else {
    set('position', 'relative')
    set('left', `${x}px`)
    set('top', `${y}px`)
    set('right', 'auto')
    set('bottom', 'auto')
  }
  clone.removeAttribute(PIN)
}

// The color behind the page, for a picture of the whole window: the body's
// or the root's background, or white, which browsers show when neither has
// one.
function pageBackground() {
  for (const el of [document.body, document.documentElement]) {
    const color = getComputedStyle(el).backgroundColor
    if (color && color !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(color)) return color
  }
  return '#fff'
}

// Draws the element that holds `rect` (or `host`) and crops it to `rect`,
// as a canvas. Each step is logged with its time into `log`, which goes with
// the note, so a slow or failed capture shows where it stalled. Any image,
// video or font it loads gets 4 seconds, so one stuck asset is skipped rather
// than holding up the rest.
async function draw(rect, log, { host = container(rect), scale = Math.min(2, window.devicePixelRatio || 1), label = '' } = {}) {
  const t0 = performance.now()
  const mark = (step) => log.push(`${label}${Math.round(performance.now() - t0)}ms ${step}`)
  const box = host.getBoundingClientRect()
  const whole = host === document.documentElement
  mark(`host ${describe(host) || host.tagName.toLowerCase()} ${Math.round(box.width)}x${Math.round(box.height)}`)
  // Only what touches the slice is drawn. Everything else is marked, kept
  // in the copy at its own size but hidden and without its children, so a
  // tall host costs little more than the slice itself and nothing in the
  // slice moves. (Leaving those elements out of the copy entirely would let
  // what's below them move up into the slice.)
  const skipped = markOutside(host, rect)
  mark(`skipped ${skipped.length} elements outside the slice`)
  const pinned = whole ? markPinned() : []
  if (pinned.length) mark(`pinned ${pinned.length} fixed or sticky elements`)
  let lastProgress = 0
  let shot
  try {
    shot = await domToPng(host, {
      scale,
      timeout: 4000,
      progress: (current, total) => {
        if (current === total || current - lastProgress >= 5) {
          lastProgress = current
          mark(`assets ${current}/${total}`)
        }
      },
      ...(whole && {
        width: window.innerWidth,
        height: window.innerHeight,
        backgroundColor: pageBackground(),
        style: { transform: `translate(${-window.scrollX}px, ${-window.scrollY}px)` }
      }),
      filter: (node) => {
        if (node.dataset && 'taglio' in node.dataset) return false
        return !(node.parentElement && node.parentElement.hasAttribute(SKIP))
      },
      onCloneEachNode: (clone) => {
        if (clone.nodeType === 1 && clone.hasAttribute(PIN)) pin(clone)
        if (clone.nodeType !== 1 || !clone.hasAttribute(SKIP)) return
        const [width, height, inline] = clone.getAttribute(SKIP).split(',')
        clone.style.setProperty('visibility', 'hidden', 'important')
        clone.style.setProperty('width', `${width}px`, 'important')
        clone.style.setProperty('height', `${height}px`, 'important')
        clone.style.setProperty('box-sizing', 'border-box', 'important')
        if (inline === '1') clone.style.setProperty('display', 'inline-block', 'important')
        clone.removeAttribute(SKIP)
      }
    })
  } finally {
    for (const el of skipped) el.removeAttribute(SKIP)
    for (const el of pinned) el.removeAttribute(PIN)
  }
  mark('rendered')
  // The load event rather than decode(), which never settles in a tab
  // that isn't showing.
  const image = new Image()
  await new Promise((resolve, reject) => {
    image.onload = resolve
    image.onerror = () => reject(new Error("couldn't read the rendered picture"))
    image.src = shot
  })
  const left = whole ? rect.x : rect.x - box.left
  const top = whole ? rect.y : rect.y - box.top
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(rect.width * scale)
  canvas.height = Math.round(rect.height * scale)
  canvas.getContext('2d').drawImage(image, left * scale, top * scale, rect.width * scale, rect.height * scale, 0, 0, canvas.width, canvas.height)
  return canvas
}

// The whole window at its own size in CSS pixels, with the slice outlined,
// so the note shows where on the page the slice is.
async function renderScreen(slice, log) {
  const view = { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight }
  const canvas = await draw(view, log, { host: document.documentElement, scale: 1, label: 'screen ' })
  const context = canvas.getContext('2d')
  context.strokeStyle = MAGENTA
  context.lineWidth = 3
  context.strokeRect(slice.x - 1.5, slice.y - 1.5, slice.width + 3, slice.height + 3)
  return canvas.toDataURL('image/jpeg', 0.8)
}

// Gives `work` `seconds` to finish, or rejects.
const within = (work, seconds) =>
  Promise.race([work, new Promise((resolve, reject) => setTimeout(() => reject(new Error(`timed out after ${seconds}s`)), seconds * 1000))])

// Notes waiting for a terminal, kept whole (picture included) in IndexedDB,
// which holds far more than localStorage and survives a reload.
const outbox = {
  db: null,
  open() {
    this.db = this.db || new Promise((resolve, reject) => {
      const req = indexedDB.open(KEY, 1)
      req.onupgradeneeded = () => req.result.createObjectStore('notes', { keyPath: 'key' })
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    return this.db
  },
  async run(mode, fn) {
    const db = await this.open()
    return new Promise((resolve, reject) => {
      const tx = db.transaction('notes', mode)
      const req = fn(tx.objectStore('notes'))
      tx.oncomplete = () => resolve(req && req.result)
      tx.onerror = () => reject(tx.error)
    })
  },
  put: (note) => outbox.run('readwrite', (s) => s.put(note)),
  all: () => outbox.run('readonly', (s) => s.getAll()),
  remove: (key) => outbox.run('readwrite', (s) => s.delete(key))
}

// The connection to `taglio watch`. The pencil asks /health every few
// seconds while the tab is visible; the answer names the project, so with
// several projects open it's clear which terminal a page talks to.
let connection = { ok: false, project: null }
let button = null
let dot = null

async function check() {
  let next = { ok: false, project: null }
  try {
    const res = await fetch(`${SERVER}/health`, { cache: 'no-store' })
    if (res.ok) next = { ok: true, ...(await res.json()) }
  } catch {}
  const changed = next.ok !== connection.ok
  connection = next
  paintButton()
  if (connection.ok) flush()
  if (changed) render()
}

// Every 3 seconds while connected or while a note waits, so a note goes as
// soon as a terminal connects. Otherwise every 15 seconds, since each failed
// check logs a connection error in the browser's console. Opening the slice
// checks at once.
async function waiting() {
  try {
    return (await outbox.all()).length > 0
  } catch {
    return false
  }
}

function watchConnection() {
  let next = 0
  const loop = async () => {
    if (document.visibilityState === 'visible') await check()
    next = setTimeout(loop, connection.ok || (await waiting()) ? 3000 : 15000)
  }
  loop()
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return
    clearTimeout(next)
    loop()
  })
}

function paintButton() {
  if (!button) return
  css(dot, { background: connection.ok ? '#30d158' : '#8e8e93' })
  const n = styles ? count(styles.edits()) : 0
  button.title = n
    ? `See ${amount(styles.edits())}. Alt+Shift+S slices`
    : connection.ok
    ? `taglio, connected to ${connection.project} (Alt+Shift+S)`
    : 'taglio, not connected. Run /taglio in Claude Code, or npx taglio watch (Alt+Shift+S)'
  button.setAttribute('aria-label', button.title)
}

let flushing = false
async function flush() {
  if (flushing) return
  flushing = true
  try {
    const waiting = (await outbox.all()).sort((a, b) => a.key.localeCompare(b.key))
    for (const note of waiting) {
      if (!(await deliver(note))) break
      await outbox.remove(note.key)
    }
  } catch {}
  flushing = false
}

// Sends one note. True when the server took it, false when it couldn't be
// reached (the note keeps waiting). A note the server refuses is marked
// failed, with the server's reason.
async function deliver({ key, payload }) {
  let response
  try {
    response = await fetch(`${SERVER}/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    })
  } catch {
    connection = { ok: false, project: null }
    paintButton()
    update(key, { state: 'waiting' })
    return false
  }
  const result = await response.json().catch(() => null)
  if (response.ok && result && result.ok) {
    putBack.delete(key)
    update(key, { id: result.id, state: 'queued' })
  } else {
    update(key, { state: 'failed', message: (result && result.error) || 'Could not send', doneAt: Date.now() })
    returnStyles(key)
  }
  return true
}

// Sends a note, or keeps it in the browser until a terminal connects.
async function hand(key, payload) {
  if (connection.ok && (await deliver({ key, payload }))) return
  try {
    await outbox.put({ key, payload })
    update(key, { state: 'waiting' })
  } catch {
    update(key, { state: 'failed', message: 'Could not keep the note for later', doneAt: Date.now() })
    returnStyles(key)
  }
}

const page = () => ({
  url: window.location.pathname + window.location.search,
  title: document.title,
  viewport: { width: window.innerWidth, height: window.innerHeight, scrollX: Math.round(window.scrollX), scrollY: Math.round(window.scrollY) },
  environment: environment()
})

// The CSS changed in the inspector and not sent yet.
let styles = null
let panel = null
let badge = null
let badged = false
let counted = 0
let listed = ''

// For each note of style changes not taken yet, what puts them back on the
// list if it fails.
const putBack = new Map()
function returnStyles(key) {
  putBack.get(key)?.()
  putBack.delete(key)
}

// The changes alone, without whether a reload has undone them.
const gist = (edits) => JSON.stringify(edits.map(({ onPage, ...edit }) => edit))

const amount = (edits) => `${count(edits)} style change${count(edits) === 1 ? '' : 's'}`

function watchStyles() {
  const scratch = document.createElement('i').style
  styles = createStyleWatch({
    sheets: () => [...document.styleSheets, ...(document.adoptedStyleSheets || [])],
    storage: window.sessionStorage,
    key: `${KEY}:styles`,
    path: () => window.location.pathname,
    parts: (property, value) => {
      scratch.cssText = `${property}: ${value}`
      return [...scratch]
    },
    computed: (selector, property) => {
      try {
        return getComputedStyle(document.querySelector(selector)).getPropertyValue(property)
      } catch {
        return null // nothing matches, or it's a keyframe
      }
    },
    onChange: (edits) => {
      const n = count(edits)
      if (n && n >= counted && gist(edits) !== listed) bump()
      counted = n
      listed = gist(edits)
      render()
      if (panel) openStyles()
    }
  })
  counted = count(styles.edits())
  listed = gist(styles.edits())
  render()
  // Twice a second while the tab is visible, or less often on a page with so
  // many rules that a scan would take more than a hundredth of the time.
  const loop = () => {
    let took = 0
    if (document.visibilityState === 'visible') {
      const start = performance.now()
      styles.scan()
      took = performance.now() - start
    }
    setTimeout(loop, Math.max(500, took * 100))
  }
  loop()
}

// The pencil swells and settles, so a change made over in the inspector is
// seen to arrive here.
function bump() {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  button.animate(
    [{ transform: 'scale(1)' }, { transform: 'scale(1.1)', offset: 0.35 }, { transform: 'scale(.98)', offset: 0.7 }, { transform: 'scale(1)' }],
    { duration: 340, easing: 'ease-out' }
  )
}

function paintBadge(n) {
  const arrives = n > 0 && !badged
  const goes = !n && badged
  badged = n > 0
  if (n) {
    badge.getAnimations().forEach((a) => a.cancel())
    css(badge, { display: 'grid' })
    badge.textContent = n > 99 ? '99+' : n
  }
  if (goes) {
    const out = badge.animate([{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(0)' }], { duration: 160, easing: 'ease-in' })
    out.onfinish = () => css(badge, { display: 'none' })
  }
  if (arrives) {
    badge.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: 'ease-out' })
    // Grows from nothing, a little past its size once, and settles.
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      badge.animate([{ transform: 'scale(0)' }, { transform: 'scale(1)' }], { duration: 380, easing: 'cubic-bezier(.3, 1.45, .5, 1)' })
    }
  }
  paintButton()
}

async function sendStyles(text = '') {
  styles.scan(true)
  const edits = styles.edits()
  closeStyles()
  if (!edits.length) return
  const key = `${Date.now()}`
  const note = text.trim() || `${amount(edits)} from the inspector`
  const payload = {
    note,
    ...page(),
    rect: null,
    elements: [],
    styleChanges: edits,
    errors: [],
    failedRequests: []
  }
  track({ key, id: null, note, state: 'sending' })
  putBack.set(key, styles.clear(edits))
  await hand(key, payload)
}

// Out of the pencil, which is under its bottom left corner.
const FROM_PENCIL = '22px calc(100% + 32px)'

// More text, so darker and more frosted than a pill.
const PANE = { tint: 'rgba(12,12,14,.72)', solid: '#1c1c1e', blur: 14 }

function closeStyles() {
  if (panel) leave(panel, { origin: FROM_PENCIL, to: 0.6 })
  panel = null
}

// A cross, drawn rather than typed so it's centred and its weight is ours. The
// button is 24px, larger than the cross, and its margins take back the extra.
const cross = (parent) => {
  const el = make('button', {
    flex: 'none', display: 'grid', placeItems: 'center', width: '24px', height: '24px', margin: '-4px -7px -4px -3px', padding: '0',
    border: '0', background: 'none', color: 'rgba(255,255,255,.92)', cursor: 'pointer'
  }, parent)
  el.type = 'button'
  el.innerHTML = '<svg width="9" height="9" viewBox="0 0 9 9" fill="none" stroke="currentColor" stroke-width="1.33" stroke-linecap="round" aria-hidden="true" style="display:block"><path d="M.9.9l7.2 7.2M8.1.9L.9 8.1"/></svg>'
  return el
}

const textButton = (parent, label, onClick) => {
  const el = make('button', {
    height: '24px', padding: '0 10px', border: '.5px solid rgba(255,255,255,.14)', borderRadius: '12px', flex: 'none',
    background: 'rgba(255,255,255,.1)', color: 'rgba(255,255,255,.85)', font: `500 12px/1 ${FONT}`, cursor: 'pointer'
  }, parent)
  el.type = 'button'
  el.textContent = label
  el.addEventListener('click', onClick)
  return el
}

// The list behind the count: each rule with its old and new values, a cross
// to leave one out, and room for a note. Only the list scrolls, so Send stays
// in view in a short window, as with the inspector docked below.
function openStyles() {
  const typed = panel?.querySelector('textarea')?.value || ''
  const edits = styles.edits()
  if (!edits.length) return closeStyles()
  const before = panel
  before?.remove()
  panel = make('div', {
    position: 'fixed', left: '14px', bottom: '68px', zIndex: Z, width: '340px', maxWidth: 'calc(100vw - 28px)', maxHeight: 'calc(100vh - 90px)',
    boxSizing: 'border-box', display: 'flex', flexDirection: 'column', padding: '16px', color: '#fff',
    font: `12px/1.45 ${FONT}`, textAlign: 'left'
  })
  glass(panel, { ...PANE, radius: 22 })
  if (!before) arrive(panel, { from: 0.85, over: 0.012, origin: FROM_PENCIL })
  const list = make('div', { flex: '0 1 auto', minHeight: '0', overflow: 'auto', marginBottom: '8px' }, panel)
  const mono = 'ui-monospace, Menlo, monospace'
  for (const edit of edits) {
    const item = make('div', { display: 'flex', gap: '8px', alignItems: 'flex-start', marginBottom: '10px' }, list)
    const text = make('div', { flex: '1', minWidth: '0', overflowWrap: 'anywhere', font: `11px/1.5 ${mono}` }, item)
    const line = (content, color) => (make('div', { color }, text).textContent = content)
    for (const block of edit.within) line(block, 'rgba(255,255,255,.5)')
    line(edit.selector, '#fff')
    if (edit.renamedFrom) line(`was ${edit.renamedFrom}`, 'rgba(255,255,255,.5)')
    for (const c of edit.changes) line(`${c.property}: ${c.before ?? 'not set'} → ${c.after ?? 'removed'}`, 'rgba(255,255,255,.75)')
    if (!edit.onPage) line('Reloaded since, so not on the page now', 'rgba(255,255,255,.5)')
    const drop = cross(item)
    css(drop, { marginTop: '-3.5px' }) // level with the first line
    drop.setAttribute('aria-label', `Leave out ${edit.selector}`)
    drop.addEventListener('click', () => styles.clear([edit]))
  }
  const area = make('textarea', {
    flex: 'none', width: '100%', height: '40px', boxSizing: 'border-box', resize: 'none', border: '0', outline: 'none', padding: '0',
    background: 'transparent', color: '#fff', font: `14px/1.4 ${FONT}`
  }, panel)
  area.placeholder = 'Add a note if you like. Enter sends.'
  area.value = typed
  area.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeStyles()
    if (event.key !== 'Enter' || event.shiftKey) return
    event.preventDefault()
    sendStyles(area.value)
  })
  const row = make('div', { display: 'flex', flex: 'none', gap: '8px' }, panel)
  textButton(row, 'Clear all', () => styles.clear(edits))
  css(textButton(row, 'Slice', start), { marginRight: 'auto' })
  textButton(row, 'Close', closeStyles)
  textButton(row, 'Send', () => sendStyles(area.value))
  area.focus()
}

// The tray beside the pencil: one pill per note, showing where it is.
// Sending, Waiting and Sent come from the page; Claude marks a note
// Processing and then Done (`taglio status`), which the page picks up by
// asking the server every two seconds while any note is open. The list is
// kept in localStorage, so it survives the reloads a code change brings. A
// done note stays 30 seconds, then goes.
const LABEL = { sending: 'Sending…', waiting: 'Waiting', queued: 'Sent', processing: 'Processing', done: 'Done', failed: 'Failed' }
const DOT = { sending: '#8e8e93', waiting: '#8e8e93', queued: BLUE, processing: '#ffd60a', done: '#30d158', failed: '#ff453a' }
const KEEP = 30000

const load = () => {
  try {
    return JSON.parse(localStorage.getItem(KEY)) || []
  } catch {
    return []
  }
}
const save = (list) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(list))
  } catch {}
}

let tray = null
let timer = 0
let drawn = false
const rows = new Map() // what a pill is for -> { el, sign }

// Dark enough for white text over a white page.
const DARK = { tint: 'rgba(12,12,14,.62)', solid: '#1c1c1e' }

const pill = () =>
  glass(
    make('div', {
      display: 'flex', alignItems: 'center', gap: '8px', maxWidth: '340px', minHeight: '44px', boxSizing: 'border-box', padding: '10px 17px 10px 14px',
      color: '#fff', font: `12px/1.3 ${FONT}`, pointerEvents: 'auto'
    }, tray),
    { ...DARK, radius: 22, shadow: '0 6px 20px rgba(0,0,0,.3)' }
  )

function hintPill() {
  const el = pill()
  el.textContent = 'Notes wait here until a terminal connects. Run /taglio in Claude Code.'
  return el
}

function notePill(n) {
  const row = pill()
  row.title = [n.note, n.message].filter(Boolean).join('\n\n')
  const light = make('span', { flex: 'none', width: '8px', height: '8px', borderRadius: '50%', background: DOT[n.state] || BLUE }, row)
  if (n.state === 'sending' || n.state === 'processing') light.animate([{ opacity: 1 }, { opacity: 0.3 }, { opacity: 1 }], { duration: 1200, iterations: Infinity })
  const text = make('span', { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, row)
  const label = make('strong', { fontWeight: '600', marginRight: '6px' }, text)
  label.textContent = LABEL[n.state] || n.state
  text.append((n.state === 'done' || n.state === 'failed') && n.message ? n.message : n.note || '(no note)')
  if (n.state === 'done' || n.state === 'failed') {
    const close = cross(row)
    close.setAttribute('aria-label', 'Dismiss')
    close.addEventListener('click', () => {
      save(load().filter((m) => m.key !== n.key))
      render()
    })
  }
  return row
}

function stylesPill(edits) {
  const row = pill()
  css(row, { padding: '5px 6px 5px 17px' })
  const open = make('button', { padding: '0', border: '0', background: 'none', color: '#fff', font: `600 12px/1.3 ${FONT}`, cursor: 'pointer' }, row)
  open.type = 'button'
  open.textContent = count(edits) === 1 ? 'Style change' : 'Style changes'
  open.setAttribute('aria-label', `See ${amount(edits)}`)
  open.title = 'See what changed'
  open.addEventListener('click', () => (panel ? closeStyles() : openStyles()))
  css(textButton(row, 'Send', () => sendStyles(panel?.querySelector('textarea')?.value)), { height: '32px', padding: '0 14px', borderRadius: '16px' })
  return row
}

// Draws the pills. One whose contents are the same stays as it is, a new one
// grows out from the pencil, one that's done is drawn back into it, and the
// rest slide to their new places. The ones there when the page loads don't
// move: a page that reloads on every save would never be still.
function render() {
  const now = Date.now()
  const list = load().filter((n) => !(n.state === 'done' && n.doneAt && now - n.doneAt > KEEP))
  save(list)
  const edits = styles ? styles.edits() : []
  const wanted = []
  if (!connection.ok && list.some((n) => n.state === 'waiting')) wanted.push(['hint', '', hintPill])
  for (const n of list.slice(-5)) wanted.push([n.key, JSON.stringify([n.state, n.note, n.message]), () => notePill(n)])
  if (edits.length) wanted.push(['styles', String(count(edits)), () => stylesPill(edits)])

  const tops = new Map([...rows].map(([key, { el }]) => [key, el.offsetTop - tray.offsetHeight]))
  const keys = new Set(wanted.map(([key]) => key))
  for (const [key, { el }] of rows) {
    if (keys.has(key)) continue
    rows.delete(key)
    // Out of the column but where it was, so the others can close up.
    css(el, { position: 'absolute', left: '0', bottom: `${tray.offsetHeight - el.offsetTop - el.offsetHeight}px`, width: `${el.offsetWidth}px` })
    leave(el, { origin: '-32px 50%' })
  }
  const fresh = []
  for (const [key, sign, build] of wanted) {
    const row = rows.get(key)
    if (row?.sign === sign) {
      tray.append(row.el)
      continue
    }
    const el = build()
    if (row) row.el.replaceWith(el)
    else fresh.push(el)
    tray.append(el)
    rows.set(key, { el, sign })
  }
  if (drawn) {
    for (const [key, { el }] of rows) if (tops.has(key)) settle(el, tops.get(key) - (el.offsetTop - tray.offsetHeight))
    for (const el of fresh) arrive(el, { origin: '-32px 50%' })
  }
  paintBadge(count(edits))
  poll(list)
}

function poll(list) {
  clearTimeout(timer)
  const open = list.filter((n) => n.id && (n.state === 'queued' || n.state === 'processing'))
  const pending = list.some((n) => n.state === 'done')
  if (!open.length) {
    // Keep ticking while a done note waits to fade.
    if (pending) timer = setTimeout(render, 5000)
    return
  }
  timer = setTimeout(async () => {
    try {
      const res = await fetch(`${SERVER}/status?ids=${open.map((n) => n.id).join(',')}`, { cache: 'no-store' })
      const states = await res.json()
      save(load().map((n) => {
        const s = states[n.id]
        if (!s || s.state === 'queued' || s.state === n.state) return n
        return { ...n, state: s.state, message: s.message || null, doneAt: s.state === 'done' ? Date.now() : n.doneAt }
      }))
    } catch {}
    render()
  }, 2000)
}

function track(entry) {
  save([...load(), entry])
  render()
}

function update(key, patch) {
  save(load().map((n) => (n.key === key ? { ...n, ...patch } : n)))
  render()
}

let active = false

function start() {
  if (active) return
  active = true
  closeStyles()
  check()
  const shade = make('div', { position: 'fixed', inset: '0', zIndex: Z, cursor: 'crosshair', background: 'rgba(0,0,0,.18)' })
  const box = make('div', { position: 'fixed', zIndex: Z + 1, border: `1.5px solid ${BLUE}`, background: 'rgba(10,132,255,.08)', display: 'none', pointerEvents: 'none', borderRadius: '2px' })
  // Without a terminal the slice still works, and a line at the top says
  // where the note will go.
  let banner = null
  if (!connection.ok) {
    banner = make('div', {
      position: 'fixed', top: '14px', left: '50%', transform: 'translateX(-50%)', zIndex: Z + 2, padding: '8px 14px',
      color: '#fff', font: `13px/1.35 ${FONT}`,
      pointerEvents: 'none', maxWidth: 'calc(100vw - 28px)', textAlign: 'center'
    })
    glass(banner, { ...PANE, radius: 18 })
    banner.textContent = 'No terminal connected yet. Your note will wait until you run /taglio in Claude Code.'
  }
  let from = null
  let rect = null
  let form = null

  const finish = () => {
    active = false
    shade.remove()
    box.remove()
    banner?.remove()
    if (form) leave(form, { origin: '0 0', to: 0.7 })
    window.removeEventListener('keydown', onKey, true)
  }
  const onKey = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      finish()
    }
  }
  window.addEventListener('keydown', onKey, true)

  const ask = () => {
    form = make('div', {
      position: 'fixed', zIndex: Z + 2, width: '300px', padding: '14px', boxSizing: 'border-box'
    })
    glass(form, { ...PANE, radius: 22 })
    arrive(form, { from: 0.85, over: 0.012, origin: '0 0' })
    const below = rect.y + rect.height + 140 < window.innerHeight
    css(form, {
      left: `${Math.max(8, Math.min(rect.x, window.innerWidth - 316))}px`,
      top: below ? `${rect.y + rect.height + 8}px` : `${Math.max(8, rect.y - 120)}px`
    })
    const area = make('textarea', {
      width: '100%', height: '72px', boxSizing: 'border-box', resize: 'none', border: '0', outline: 'none',
      background: 'transparent', color: '#fff', font: `14px/1.4 ${FONT}`
    }, form)
    area.placeholder = 'What should change? Enter sends, Esc cancels.'
    area.focus()
    const row = make('div', { display: 'flex', justifyContent: 'flex-end', marginTop: '4px' }, form)
    const sendButton = make('button', {
      height: '30px', padding: '0 14px', border: '.5px solid rgba(255,255,255,.14)', borderRadius: '15px',
      background: 'rgba(255,255,255,.1)', color: 'rgba(255,255,255,.85)', font: `500 13px/1 ${FONT}`, cursor: 'pointer'
    }, row)
    sendButton.type = 'button'
    sendButton.textContent = 'Send'
    sendButton.addEventListener('mouseenter', () => css(sendButton, { background: 'rgba(255,255,255,.18)' }))
    sendButton.addEventListener('mouseleave', () => css(sendButton, { background: 'rgba(255,255,255,.1)' }))
    sendButton.addEventListener('click', () => send())
    area.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.shiftKey) return
      event.preventDefault()
      send()
    })
    const send = async () => {
      const note = area.value.trim()
      const slice = rect
      finish()
      const key = `${Date.now()}`
      track({ key, id: null, note, state: 'sending' })
      // Wait a moment so the overlay is gone before the page is read. A timer
      // rather than animation frames, which a background tab pauses.
      await new Promise((resolve) => setTimeout(resolve, 60))
      const now = Date.now()
      const elements = nodesIn(slice).slice(0, 16).map(details)
      const captureLog = []
      // The slice gets 20 seconds and the whole window 10 more. If either
      // fails or takes longer, the note still goes, with the reason.
      let png = null
      let captureError = null
      try {
        png = (await within(draw(slice, captureLog), 20)).toDataURL('image/png')
      } catch (error) {
        captureError = String((error && error.message) || error)
        console.warn('[taglio] screenshot failed', error)
      }
      let screenshot = null
      let screenshotError = null
      try {
        screenshot = await within(renderScreen(slice, captureLog), 10)
      } catch (error) {
        screenshotError = String((error && error.message) || error)
      }
      const payload = {
        note,
        ...page(),
        rect: { x: Math.round(slice.x), y: Math.round(slice.y), width: Math.round(slice.width), height: Math.round(slice.height) },
        elements,
        errors: before(errors, now),
        failedRequests: before(failures, now),
        png,
        screenshot,
        captureError,
        screenshotError,
        captureLog
      }
      await hand(key, payload)
    }
  }

  shade.addEventListener('mousedown', (event) => {
    event.preventDefault()
    from = { x: event.clientX, y: event.clientY }
    css(box, { display: 'block', left: `${from.x}px`, top: `${from.y}px`, width: '0', height: '0' })
  })
  shade.addEventListener('mousemove', (event) => {
    if (!from) return
    const x = Math.min(from.x, event.clientX)
    const y = Math.min(from.y, event.clientY)
    css(box, { left: `${x}px`, top: `${y}px`, width: `${Math.abs(event.clientX - from.x)}px`, height: `${Math.abs(event.clientY - from.y)}px` })
  })
  shade.addEventListener('mouseup', (event) => {
    if (!from) return
    let x = Math.min(from.x, event.clientX)
    let y = Math.min(from.y, event.clientY)
    let width = Math.abs(event.clientX - from.x)
    let height = Math.abs(event.clientY - from.y)
    // A click rather than a drag takes the element under it.
    if (width < 8 && height < 8) {
      shade.style.pointerEvents = 'none'
      const el = document.elementFromPoint(event.clientX, event.clientY)
      shade.style.pointerEvents = ''
      if (el) ({ x, y, width, height } = el.getBoundingClientRect())
      css(box, { left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` })
    }
    from = null
    rect = { x, y, width, height }
    shade.style.cursor = 'default'
    banner?.remove()
    ask()
  })
}

export function mount({ port = 4519, server } = {}) {
  if (button) return
  SERVER = server || `http://localhost:${port}`
  KEY = `taglio:${new URL(SERVER).port || port}`
  listen()
  // A 44px magenta circle with a solid pencil, so it reads as a tool rather
  // than part of the page, and a dot on it for the connection.
  button = make('button', {
    position: 'fixed', left: '14px', bottom: '14px', zIndex: Z - 1, width: '44px', height: '44px', padding: '0',
    display: 'grid', placeItems: 'center',
    color: '#fff', cursor: 'pointer'
  })
  tinted(button, { rgb: '255,62,214', solid: '#d42fb0', radius: 22, shadow: '0 6px 20px rgba(0,0,0,.22)' })
  button.type = 'button'
  // Material Icons "edit".
  button.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>'
  dot = make('span', {
    position: 'absolute', right: '1px', bottom: '1px', width: '11px', height: '11px', borderRadius: '50%',
    border: '2px solid #fff', boxSizing: 'border-box', background: '#8e8e93'
  }, button)
  // The count of style changes sits top right, where a badge is expected, so
  // the connection's dot is at the bottom.
  badge = make('span', {
    position: 'absolute', right: '-4px', top: '-4px', minWidth: '18px', height: '18px', padding: '0 5px', boxSizing: 'border-box',
    borderRadius: '9px', background: '#fff', color: '#1c1c1e', font: `700 11px/1 ${FONT}`, placeItems: 'center', display: 'none',
    boxShadow: '0 1px 4px rgba(0,0,0,.35)'
  }, button)
  // A badge asks to be pressed to see what it counts, so then the pencil opens
  // the list, which has a button for slicing.
  button.addEventListener('click', () => {
    if (panel) closeStyles()
    else if (styles.edits().length) openStyles()
    else start()
  })
  // A pill is as tall as the pencil, and the lowest one is level with it. More
  // stack upwards.
  tray = make('div', {
    position: 'fixed', left: '68px', bottom: '14px', zIndex: Z - 1, display: 'flex', flexDirection: 'column',
    alignItems: 'flex-start', gap: '6px', pointerEvents: 'none'
  })
  // A note left Sending by a reload mid-capture never finished; drop it.
  save(load().filter((n) => n.state !== 'sending'))
  paintButton()
  render()
  watchStyles()
  drawn = true
  watchConnection()
  window.addEventListener('keydown', (event) => {
    if (event.altKey && event.shiftKey && event.code === 'KeyS') {
      event.preventDefault()
      start()
    }
  })
}
