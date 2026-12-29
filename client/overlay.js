// The taglio overlay: a pencil in the page's bottom left corner. Press it, or
// Alt+Shift+S, drag round what you mean (or click something without text), type a note
// and press Enter or Send. Esc cancels. It sends the note to `taglio watch`
// in your terminal, which saves it and hands it to Claude Code, with:
//
// - a PNG of the slice, and a JPEG of the whole window with the slice marked;
// - the elements under the slice, with their text, classes, key styles and,
//   in a development build of React, Vue or Svelte, the component and file;
// - the URL, the window's size and settings (color scheme, language);
// - errors and failed requests the page had before the slice.
//
// Add, rather than Send, keeps the slice on the page as a numbered annotation
// and lets you slice the next thing. Send all sends each as a note of its own.
// Once there are annotations, Enter adds and Cmd or Ctrl+Enter sends them all.
//
// Clicking some text, rather than dragging, lets you type on it. The tick keeps
// the change as an annotation with the old and new text, and the cross puts the
// old text back (text.js).
//
// The tray beside the pencil shows each note's status: Sent, Processing, Done.
// Annotations sent together share one bar, which opens to list them, and one
// Claude hasn't started can be cancelled there.
//
// CSS changed in the browser's inspector is counted in a badge on the pencil,
// which bumps with each change, and has a Send button in the tray. It goes as
// a note of its own (styles.js).
//
// A dot on the pencil shows whether a terminal is connected. Every note is
// saved in the browser first (IndexedDB, so a reload keeps it) and sent from
// there, at once or as soon as a terminal connects.
//
// Plain DOM rather than React, so it works with any framework and can't
// disturb the page's own rendering.

import { domToPng } from 'modern-screenshot'
import { arrive, glass, leave, settle, tinted } from './glass.js'
import { count, createStyleWatch } from './styles.js'
import { composing, editable, rawText, readText, swallowRelease, takeBack, textNodes, typeOn, writeText } from './text.js'

const BLUE = '#0a84ff'
// Annotations kept on the page: darker, so the white number is easy to read.
const NUMBER = '#0064d2'
const MAGENTA = '#f0f'
const Z = 2147483000
const FONT = '-apple-system, system-ui, sans-serif'

// Opened at one of the computer's own addresses, as on a phone on the same
// Wi-Fi, the page has the watch at that address too. There `localhost` is the
// phone.
const NEARBY = /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\.[\d.]+$|\.local$/
const watchAt = (port) => `http://${NEARBY.test(window.location.hostname) ? window.location.hostname : 'localhost'}:${port}`

let SERVER = 'http://localhost:4519'
// The other place to look. On the computer itself, the page can be at its own
// address while the watch listens on localhost only.
let ELSEWHERE = null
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
// records its size. An element outside it stays unmarked when something in it
// reaches the slice, such as a page wrapper with height: 100%, whose box is
// one window tall while its content runs on below. Returns the marked
// elements, to unmark afterwards.
const SKIP = 'data-taglio-skip'
function markOutside(host, rect) {
  const pad = 24
  const marked = []
  const isOutside = (r) => r.right < rect.x - pad || r.left > rect.x + rect.width + pad || r.bottom < rect.y - pad || r.top > rect.y + rect.height + pad
  // Every element that touches the slice, and all it sits in.
  const reaching = new Set([host])
  for (const el of host.querySelectorAll('*')) {
    const r = el.getBoundingClientRect()
    if ((!r.width && !r.height) || isOutside(r) || el.closest('[data-taglio]')) continue
    for (let up = el; up && !reaching.has(up); up = up.parentElement) reaching.add(up)
  }
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_ELEMENT)
  let node = walker.nextNode()
  while (node) {
    const r = node.getBoundingClientRect()
    if (!reaching.has(node) && isOutside(r) && (r.width || r.height) && !('taglio' in node.dataset)) {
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

// The colors behind `host`, from the page's own to its parent's. A picture of
// `host` alone would leave them out, and white text on a dark page would come
// out as white on nothing.
function colorsBehind(host) {
  const colors = []
  for (let el = host.parentElement; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
    colors.unshift(getComputedStyle(el).backgroundColor)
  }
  return [pageBackground(), ...colors]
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
  const context = canvas.getContext('2d')
  for (const color of colorsBehind(host)) {
    context.fillStyle = color
    context.fillRect(0, 0, canvas.width, canvas.height)
  }
  context.drawImage(image, left * scale, top * scale, rect.width * scale, rect.height * scale, 0, 0, canvas.width, canvas.height)
  return canvas
}

// What a slice sits in: the smallest element that covers it, and where in
// that element it is. So the slice can be found again after the page scrolls.
function anchorOf(slice) {
  const host = container(slice)
  const b = host.getBoundingClientRect()
  const same = [b.left - slice.x, b.top - slice.y, b.width - slice.width, b.height - slice.height].every((d) => Math.abs(d) < 1.5)
  return { host, x: slice.x - b.left, y: slice.y - b.top, width: slice.width, height: slice.height, same }
}

// Where an anchored slice is in the window now, or null when what it's in has
// gone. A slice of exactly one element keeps that element's size.
function find({ host, x, y, width, height, same }) {
  if (!host.isConnected) return null
  const b = host.getBoundingClientRect()
  return same ? { x: b.left, y: b.top, width: b.width, height: b.height } : { x: b.left + x, y: b.top + y, width, height }
}

// Runs `read` with the overlay out of the way of elementFromPoint, so a slice
// can be read while annotations and the slicing shade are on the page.
function seeThrough(read) {
  const own = [...document.querySelectorAll('[data-taglio]')].map((el) => [el, el.style.getPropertyValue('pointer-events')])
  for (const [el] of own) el.style.setProperty('pointer-events', 'none', 'important')
  try {
    return read()
  } finally {
    for (const [el, value] of own) {
      el.style.removeProperty('pointer-events')
      if (value) el.style.setProperty('pointer-events', value)
    }
  }
}

// Everything a note says about its slice. What's on the page is read at once,
// and the pictures are drawn after, one slice at a time, since drawing marks
// elements on the page while it works. Returns the anchor, the `facts`, and
// `pictures`, a promise of the rest. `host` is the element, when it's known.
let drawing = Promise.resolve()
function capture(slice, host) {
  const now = Date.now()
  const [anchor, elements] = seeThrough(() => [host ? { host, x: 0, y: 0, width: slice.width, height: slice.height, same: true } : anchorOf(slice), nodesIn(slice).slice(0, 16).map(details)])
  const facts = {
    ...page(),
    rect: { x: Math.round(slice.x), y: Math.round(slice.y), width: Math.round(slice.width), height: Math.round(slice.height) },
    elements,
    errors: before(errors, now),
    failedRequests: before(failures, now)
  }
  const pictures = drawing.then(async () => {
    // Wait a moment so the form is seen to close first. A timer rather than
    // animation frames, which a background tab pauses.
    await new Promise((resolve) => setTimeout(resolve, 60))
    const captureLog = []
    // The slice gets 20 seconds and the whole window 10 more. If either
    // fails or takes longer, the note still goes, with the reason.
    let png = null
    let captureError = null
    try {
      const host = anchor.host.isConnected ? { host: anchor.host } : {}
      png = (await within(draw(find(anchor) || slice, captureLog, host), 20)).toDataURL('image/png')
    } catch (error) {
      captureError = String((error && error.message) || error)
      console.warn('[taglio] screenshot failed', error)
    }
    let screenshot = null
    let screenshotError = null
    try {
      screenshot = await within(renderScreen(find(anchor) || slice, captureLog), 10)
    } catch (error) {
      screenshotError = String((error && error.message) || error)
    }
    return { png, screenshot, captureError, screenshotError, captureLog }
  })
  drawing = pictures.catch(() => {})
  return { anchor, facts, pictures }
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

// Every note not yet with the server, whole (pictures included), in IndexedDB,
// which holds far more than localStorage and survives a reload. Where the
// browser won't store one, it's kept in memory instead, until a reload.
//
// An annotation not sent yet is here too, with the tab it's in as `held`. A
// note whose pictures are still being drawn has `drawn: false`.
const outbox = {
  db: null,
  memory: new Map(),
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
      tx.onerror = tx.onabort = () => reject(tx.error)
    })
  },
  // IndexedDB saves in its own time, and a reload can come first. So until it
  // has, sessionStorage, which saves at once, has the notes without pictures.
  early(change) {
    try {
      const notes = JSON.parse(sessionStorage.getItem(`${KEY}:early`)) || {}
      if (!change) return Object.values(notes).map(({ note }) => note)
      change(notes)
      sessionStorage.setItem(`${KEY}:early`, JSON.stringify(notes))
    } catch {}
    return []
  },
  // Puts back what a reload interrupted, with the pictures if those were saved.
  async recover() {
    const notes = []
    for (const note of this.early()) {
      const saved = await this.get(note.key)
      const { png, screenshot, captureError, screenshotError, captureLog } = saved?.payload || {}
      const drawn = Boolean(saved) && saved.drawn !== false
      notes.push(drawn ? { ...note, drawn, payload: { ...note.payload, png, screenshot, captureError, screenshotError, captureLog } } : note)
    }
    if (notes.length) await this.put(notes)
  },
  // All or none, so a batch is never half sent.
  async put(notes) {
    // Named, so that this only clears what it wrote. An annotation is saved
    // again as it's sent, maybe before the first time has finished.
    const by = newKey()
    this.early((early) => {
      for (const note of notes) {
        early[note.key] = { by, note: note.payload.rect ? { ...note, drawn: false, payload: { ...note.payload, ...UNDRAWN } } : note }
      }
    })
    try {
      await this.run('readwrite', (s) => notes.forEach((note) => s.put(note)))
      this.early((early) => {
        for (const { key } of notes) if (early[key]?.by === by) delete early[key]
      })
    } catch {
      for (const note of notes) this.memory.set(note.key, note)
    }
  },
  async get(key) {
    return this.memory.get(key) || this.run('readonly', (s) => s.get(key)).catch(() => undefined)
  },
  // Changes a note if it's still here, in one step.
  async patch(key, change) {
    if (this.memory.has(key)) return void this.memory.set(key, change(this.memory.get(key)))
    try {
      await this.run('readwrite', (s) => {
        const req = s.get(key)
        req.onsuccess = () => req.result && s.put(change(req.result))
      })
    } catch {
      const note = await this.get(key)
      if (note) this.memory.set(key, change(note))
    }
  },
  async all() {
    const stored = await this.run('readonly', (s) => s.getAll()).catch(() => [])
    return [...stored.filter((note) => !this.memory.has(note.key)), ...this.memory.values()]
  },
  async remove(key) {
    this.memory.delete(key)
    this.early((early) => delete early[key])
    await this.run('readwrite', (s) => s.delete(key)).catch(() => {})
  }
}

// This tab's name, for what belongs to it. It lasts through reloads.
let TAB = null
function nameTab(fresh) {
  try {
    TAB = (!fresh && sessionStorage.getItem('taglio:tab')) || Math.random().toString(36).slice(2)
    sessionStorage.setItem('taglio:tab', TAB)
  } catch {
    TAB = TAB || Math.random().toString(36).slice(2)
  }
}

// Duplicating a tab copies its name too, so each tab holds a lock on its own.
// One that can't get it within a second is the copy, and takes a new name.
function claimTab() {
  nameTab()
  if (!navigator.locks) return Promise.resolve()
  return new Promise((resolve) => {
    const keep = () => {
      resolve()
      return new Promise(() => {})
    }
    const give = setTimeout(() => stop.abort(), 1000)
    const stop = new AbortController()
    navigator.locks.request(`taglio:tab:${TAB}`, { signal: stop.signal }, () => {
      clearTimeout(give)
      return keep()
    }).catch(() => {
      nameTab(true)
      resolve()
      navigator.locks.request(`taglio:tab:${TAB}`, keep).catch(() => {})
    })
  })
}

// The names of the tabs open now, or null in a browser that can't say.
async function openTabs() {
  try {
    const { held } = await navigator.locks.query()
    return new Set(held.map(({ name }) => /^taglio:tab:(.*)/.exec(name)?.[1]).filter(Boolean))
  } catch {
    return null
  }
}

// A note's name, which becomes its id on the server: the time, so names sort
// in order, and four characters to tell tabs apart. The server ignores a name
// it already has, so a note sent twice arrives once.
let named = 0
const newKey = () => {
  named = Math.max(Date.now(), named + 1)
  return `${new Date(named).toISOString().replace(/[:.]/g, '-')}-${Math.random().toString(36).slice(2, 6).padEnd(4, '0')}`
}

// The connection to `taglio watch`. The pencil asks /health every few
// seconds while the tab is visible; the answer names the project, so with
// several projects open it's clear which terminal a page talks to.
//
// Over the Wi-Fi the watch answers 401 until this device has paired, and
// `pair` is true.
let connection = { ok: false, project: null }

// The key this device got when it paired, sent with every request.
let paired = null
const deviceKey = () => {
  try {
    return localStorage.getItem(`${KEY}:device`) || paired
  } catch {
    return paired
  }
}

const callWatch = (path, init = {}) => {
  // Only to where the page itself comes from. On a phone, localhost is the phone.
  const key = new URL(SERVER).hostname === window.location.hostname && deviceKey()
  return fetch(SERVER + path, { cache: 'no-store', ...init, headers: { ...init.headers, ...(key && { Authorization: `Bearer ${key}` }) } })
}

let button = null
let dot = null
let lit = null // the pencil's other face, while it's on

async function check() {
  let next = { ok: false, project: null, pair: false }
  const look = async () => {
    const res = await callWatch('/health')
    if (res.ok) next = { ok: true, ...(await res.json()) }
    else if (res.status === 401) next.pair = true
  }
  const swap = () => ([SERVER, ELSEWHERE] = [ELSEWHERE, SERVER])
  try {
    await look()
  } catch {
    if (ELSEWHERE) {
      swap()
      await look().catch(swap)
    }
  }
  const changed = next.ok !== connection.ok || next.pair !== connection.pair
  connection = next
  paintButton()
  if (connection.ok && (changed || unsent())) flush()
  if (changed) render()
}

// Every 3 seconds while connected or while a note waits, so a note goes as
// soon as a terminal connects. Otherwise every 15 seconds, since each failed
// check logs a connection error in the browser's console. Opening the slice
// checks at once.
const unsent = () => load().some((n) => n.state === 'sending' || n.state === 'waiting')

let next = 0
async function loop() {
  clearTimeout(next)
  if (document.visibilityState === 'visible') await check()
  clearTimeout(next) // it may have been started again meanwhile
  next = setTimeout(loop, connection.ok || connection.pair || unsent() ? 3000 : 15000)
}

function watchConnection() {
  loop()
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') loop()
  })
}

function paintButton() {
  if (!button) return
  css(dot, { background: connection.ok ? '#30d158' : connection.pair ? '#ffd60a' : '#8e8e93' })
  const n = styles ? count(styles.edits()) : 0
  const on = Boolean(stop?.slicing)
  css(lit, { opacity: on ? '1' : '0', scale: on ? '1' : '.4', rotate: on ? '0deg' : '-90deg' })
  button.setAttribute('aria-pressed', String(on))
  button.title = on
    ? 'taglio is on. Press again or Esc to turn it off'
    : n
    ? `See ${amount(styles.edits())}. Alt+Shift+S slices`
    : connection.ok
    ? `taglio, connected to ${connection.project} (Alt+Shift+S)`
    : connection.pair
    ? 'taglio, not paired with your terminal yet'
    : 'taglio, not connected. Run /taglio in Claude Code, or npx taglio watch (Alt+Shift+S)'
  button.setAttribute('aria-label', button.title)
}

// The notes this tab is drawing pictures for, with the latest drawing of each.
// Text edited again is drawn again under the same key.
const drawingNow = new Map()
let ready = Promise.resolve()

// Sends what's waiting, oldest first. Only one tab does so at a time. Called
// again while it's at it, it goes round once more.
let flushing = false
let again = false
async function flush() {
  again = true
  if (flushing) return
  flushing = true
  try {
    await ready
    while (again && connection.ok) {
      again = false
      await (navigator.locks ? navigator.locks.request(`${KEY}:send`, sendWaiting) : sendWaiting())
    }
  } catch (error) {
    console.warn('[taglio] could not send', error)
  }
  flushing = false
}

async function sendWaiting() {
  const waiting = (await outbox.all()).filter((n) => !n.held).sort((a, b) => a.key.localeCompare(b.key))
  const open = waiting.length ? await openTabs() : null
  const late = new Set()
  for (const { key } of waiting) {
    const note = await outbox.get(key) // it may have been cancelled since
    if (!note) continue
    // One still being drawn goes when that's finished, and the rest of its
    // batch waits for it, to arrive in order. If the tab that was drawing it
    // has been closed, it goes without its pictures.
    const group = note.batch || key
    const elsewhere = note.tab !== TAB && (open ? open.has(note.tab) : Date.now() - note.since < 120000)
    const busy = note.drawn === false && (drawingNow.has(key) || elsewhere)
    if (busy) late.add(group)
    if (late.has(group)) continue
    if (!(await deliver(note))) return
    await outbox.remove(key)
  }
}

// A note as it's sent. The server takes up to 40 MB, so if the pictures make
// it larger they're left out, the whole window's first.
const LARGEST = 38e6
function bodyOf({ key, payload }) {
  let note = { ...payload, key }
  let body = JSON.stringify(note)
  for (const [picture, error] of [['screenshot', 'screenshotError'], ['png', 'captureError']]) {
    if (body.length < LARGEST) break
    note = { ...note, [picture]: null, [error]: 'The picture was too large to send' }
    body = JSON.stringify(note)
  }
  return body
}

// Sends one note. True when the server took it, false when it couldn't be
// reached (the note keeps waiting). A note the server refuses is marked
// failed, with the server's reason.
async function deliver(note) {
  const { key } = note
  let response
  try {
    response = await callWatch('/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: bodyOf(note)
    })
  } catch {}
  // Not reached, or this device's pairing has ended. Either way it waits.
  if (!response || response.status === 401) {
    connection = { ok: false, project: null, pair: Boolean(response) }
    paintButton()
    save(load().map((n) => (n.state === 'sending' ? { ...n, state: 'waiting' } : n)))
    render()
    return false
  }
  const result = await response.json().catch(() => null)
  const taken = response.ok && result && result.ok
  if (cancelled.has(key) || load().some((n) => n.key === key && n.state === 'cancelled')) {
    if (taken) callOff(result.id).catch(() => {}) // cancelled on its way
  } else if (taken) {
    update(key, { id: result.id, state: 'queued' })
  } else {
    update(key, { state: 'failed', message: (result && result.error) || 'Could not send', doneAt: Date.now() })
    returnStyles(key)
  }
  return true
}

// Shows notes in the tray, saves them, and sends them if a terminal is
// connected. Each has a `key`, its `payload`, and `drawn` when its pictures
// are still on their way.
async function post(notes, extra = () => ({})) {
  const now = Date.now()
  const all = notes.map((n, i) => ({ ...n, ...extra(i) }))
  const state = connection.ok ? 'sending' : 'waiting'
  save([...load(), ...all.map(({ key, payload, label, batch, number, edits }) => ({
    key, id: null, note: label ?? payload.note, state, tab: TAB, at: now, ...(batch && { batch, number }), ...(edits && { edits })
  }))])
  render()
  await outbox.put(all.map((n) => ({ ...n, tab: TAB, since: now })))
  // Cancelled while it was being saved.
  for (const { key } of all) if (cancelled.has(key)) await outbox.remove(key)
  if (connection.ok) flush()
  else loop()
}

// What a note says of its pictures until they're drawn, which is what it goes
// with if a reload comes first.
const UNDRAWN = {
  png: null, screenshot: null, captureError: 'The page reloaded before the picture was drawn',
  screenshotError: 'The page reloaded before the picture was drawn', captureLog: []
}

// Puts the pictures in the saved note once they're drawn. `then` gets them.
function awaitPictures(key, pictures, then = () => {}) {
  drawingNow.set(key, pictures)
  const latest = () => drawingNow.get(key) === pictures
  pictures.then(async (drawn) => {
    if (!latest()) return
    then(drawn)
    await outbox.patch(key, (n) => ({ ...n, drawn: true, payload: { ...n.payload, ...drawn } }))
  }).catch(() => {}).finally(() => {
    if (!latest()) return
    drawingNow.delete(key)
    flush()
  })
}

// After a reload: the annotations return to the page, and what was being sent
// goes on being sent. A note in the tray that isn't saved anywhere can't be.
async function recover() {
  await outbox.recover()
  const kept = await outbox.all()
  const open = await openTabs()
  restoreMarks(kept, open)
  const saved = new Map(kept.map((n) => [n.key, n]))
  save(load().flatMap((n) => {
    if (n.id || (n.state !== 'sending' && n.state !== 'waiting')) return [n]
    // Another tab's, on its way. One that's reloading isn't open for a moment.
    if (n.tab !== TAB && (open?.has(n.tab) || Date.now() - (n.at || 0) < 60000)) return [n]
    const note = saved.get(n.key)
    if (note?.held) return [] // it's an annotation on the page again
    return [note ? n : { ...n, state: 'failed', message: 'Lost when the page reloaded', doneAt: Date.now() }]
  }))
  render()
  // After a while, so tabs that are reloading as well have their names back.
  setTimeout(() => adopt().catch(() => {}), 3000)
}

// A tab without annotations takes over the last ones left by a closed tab.
async function adopt() {
  if (marks.length || !navigator.locks) return
  await navigator.locks.request(`${KEY}:adopt`, async () => {
    const open = await openTabs()
    const left = open ? (await outbox.all()).filter((n) => n.held && n.facts && !open.has(n.held)) : []
    if (!left.length || marks.length) return
    const { held } = left.reduce((a, b) => (b.since > a.since ? b : a))
    const mine = left.filter((n) => n.held === held).map((n) => ({ ...n, held: TAB }))
    for (const { key } of mine) await outbox.patch(key, (n) => ({ ...n, held: TAB }))
    restoreMarks(mine, open)
    render()
  })
}

// Notes cancelled before the server had them.
const cancelled = new Set()

// Asks the server to call a note off. Resolves to the note's state after:
// `cancelled`, or what Claude had already made of it.
async function callOff(id) {
  const res = await callWatch('/cancel', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id })
  })
  const result = await res.json().catch(() => null)
  if (result?.gone) return { state: 'cancelled' } // its file has been deleted
  if (!res.ok) throw new Error(`The watch answered ${res.status}`)
  return result
}

async function cancel({ key, id }) {
  if (id) {
    try {
      const now = await callOff(id)
      if (now.state !== 'cancelled') return update(key, { ...now, doneAt: now.state === 'done' ? Date.now() : undefined })
    } catch (error) {
      console.warn('[taglio] could not cancel', error)
      const why = error instanceof TypeError ? 'no terminal connected' : 'restart taglio watch'
      return update(key, { problem: `Couldn't cancel, ${why}`, problemAt: Date.now() })
    }
  } else {
    cancelled.add(key)
    outbox.remove(key)
    if (connection.ok) callOff(key).catch(() => {}) // in case it had just arrived
  }
  update(key, { state: 'cancelled', message: null, doneAt: Date.now() })
  returnStyles(key)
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

// For each note of style changes not started yet, what puts them back on the
// list if it fails or is cancelled.
const putBack = new Map()
function returnStyles(key) {
  const sent = load().find((n) => n.key === key)?.edits
  // After a reload, from what the tray kept.
  if (putBack.has(key)) putBack.get(key)()
  else if (sent) styles.restore(sent.list, sent.path)
  forgetStyles(key)
}

function forgetStyles(key) {
  putBack.delete(key)
  if (load().some((n) => n.key === key && n.edits)) save(load().map(({ edits, ...n }) => (n.key === key || !edits ? n : { ...n, edits })))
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
  const key = newKey()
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
  putBack.set(key, styles.clear(edits))
  await post([{ key, payload, edits: { list: edits, path: window.location.pathname } }])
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
  css(textButton(row, 'Slice', () => start()), { marginRight: 'auto' })
  textButton(row, 'Close', closeStyles)
  textButton(row, 'Send', () => sendStyles(area.value))
  area.focus()
}

// The tray beside the pencil: one pill per note, showing where it is.
// Sending, Waiting and Sent come from the page; Claude marks a note
// Processing and then Done (`taglio status`), which the page picks up by
// asking the server every two seconds while any note is open. The list is
// kept in localStorage, so it survives the reloads a code change brings. A
// done note stays 30 seconds, then goes, and a bar of annotations 30 seconds
// after the last one is done. A cancelled one says so for 6 seconds.
const LABEL = { sending: 'Sending…', waiting: 'Waiting', queued: 'Sent', processing: 'Processing', done: 'Done', failed: 'Failed', cancelled: 'Cancelled' }
const DOT = { sending: '#8e8e93', waiting: '#8e8e93', queued: BLUE, processing: '#ffd60a', done: '#30d158', failed: '#ff453a', cancelled: '#8e8e93' }
const KEEP = 30000
const BRIEF = 6000 // for what only confirms a press

const load = () => {
  try {
    return JSON.parse(localStorage.getItem(KEY)) || []
  } catch {
    return []
  }
}
// Only when it changed, since writing the same list back could undo what
// another tab has just written.
const save = (list) => {
  try {
    const text = JSON.stringify(list)
    if (text !== (localStorage.getItem(KEY) || '[]')) localStorage.setItem(KEY, text)
  } catch {}
}

let tray = null
let timer = 0
let drawn = false
let toggled = null // the bar just opened or closed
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

function pairPill() {
  const row = pill()
  css(row, { padding: '5px 6px 5px 17px' })
  make('span', { marginRight: '4px' }, row).textContent = "This device isn't paired"
  css(textButton(row, 'Pair', pairDevice), { height: '32px', padding: '0 14px', borderRadius: '16px' })
  return row
}

// Asks the watch to print a code, and trades it for this device's key.
function pairDevice() {
  stop?.()
  closeStyles()
  const shade = make('div', { position: 'fixed', inset: '0', zIndex: Z + 1, background: 'rgba(0,0,0,.18)' })
  const form = make('form', {
    position: 'fixed', zIndex: Z + 2, left: '50%', top: '20%', width: '300px', marginLeft: '-150px', padding: '16px', boxSizing: 'border-box',
    color: '#fff', font: `14px/1.4 ${FONT}`, textAlign: 'left'
  })
  glass(form, { ...PANE, radius: 22 })
  arrive(form, { from: 0.85, over: 0.012 })
  const text = make('label', { display: 'block', marginBottom: '10px' }, form)
  // 16px, or iOS zooms in on it.
  const input = make('input', {
    display: 'block', width: '100%', height: '44px', boxSizing: 'border-box', margin: '10px 0 0', padding: '0 14px', border: '0', borderRadius: '12px',
    outline: 'none', background: 'rgba(255,255,255,.12)', color: '#fff', font: `600 20px/1 ${FONT}`, letterSpacing: '4px'
  })
  Object.assign(input, { inputMode: 'numeric', autocomplete: 'one-time-code', maxLength: 6, name: 'code' })
  const says = make('span', {}, text)
  says.setAttribute('role', 'status')
  text.append(input)
  const row = make('div', { display: 'flex', justifyContent: 'flex-end', gap: '8px' }, form)
  const send = async (body) => {
    try {
      const res = await callWatch('/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      return (await res.json()) || {}
    } catch {
      return { error: "Couldn't reach taglio watch" }
    }
  }
  const newCode = async () => {
    input.value = ''
    says.textContent = 'Asking for a code...'
    const { ok, error } = await send({})
    says.textContent = ok ? 'Type the code your terminal or Claude Code shows. It works for 5 minutes.' : error || "Couldn't get a code"
  }
  const big = { height: '30px', padding: '0 14px', borderRadius: '15px', fontSize: '13px' }
  css(textButton(row, 'Cancel', () => stop?.()), { ...big, marginRight: 'auto' })
  css(textButton(row, 'New code', newCode), big)
  let trying = false
  const submit = async () => {
    const code = input.value.replace(/\D/g, '')
    if (trying || code.length !== 6) return
    trying = true
    const { ok, token, error } = await send({ code })
    trying = false
    if (!ok) {
      input.value = ''
      says.textContent = error || 'That code did not work'
      return
    }
    paired = token
    try {
      localStorage.setItem(`${KEY}:device`, token)
    } catch {}
    if (form.isConnected && !form.inert) stop?.()
    check()
  }
  input.addEventListener('input', submit)
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    submit()
  })
  const close = () => stop?.()
  const unlisten = onEscape(close)
  shade.addEventListener('click', close)
  stop = () => {
    stop = null
    shade.remove()
    leave(form, { to: 0.7 })
    unlisten()
  }
  input.focus()
  newCode()
}

function pulse(light) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  light.animate([{ opacity: 1 }, { opacity: 0.3 }, { opacity: 1 }], { duration: 1200, iterations: Infinity })
}

// What to say of a note: why it couldn't be cancelled, for a moment, then what
// Claude said of it, or else the note.
const words = (n) => n.problem || (finished(n) && n.message) || n.note || '(no note)'

const canCancel = (n) => ['sending', 'waiting', 'queued'].includes(n.state)

function notePill(n) {
  const row = pill()
  row.title = [n.note, n.message].filter(Boolean).join('\n\n')
  const light = make('span', { flex: 'none', width: '8px', height: '8px', borderRadius: '50%', background: DOT[n.state] || BLUE }, row)
  if (n.state === 'sending' || n.state === 'processing') pulse(light)
  const text = make('span', { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, row)
  const label = make('strong', { fontWeight: '600', marginRight: '6px' }, text)
  label.textContent = LABEL[n.state] || n.state
  text.append(words(n))
  if (canCancel(n)) {
    const drop = cross(row)
    drop.title = 'Cancel'
    drop.setAttribute('aria-label', 'Cancel this note')
    drop.addEventListener('click', () => cancel(n))
  }
  if (finished(n)) {
    const close = cross(row)
    close.setAttribute('aria-label', 'Dismiss')
    close.addEventListener('click', () => {
      save(load().filter((m) => m.key !== n.key))
      render()
    })
  }
  return row
}

const finished = (n) => n.state === 'done' || n.state === 'failed'

// Where a bar's annotations are as a whole, as a state and the words after it.
function progress(batch) {
  const kept = batch.filter((n) => n.state !== 'cancelled')
  const notes = kept.length ? kept : batch
  const n = notes.length
  const all = `${n} annotation${n === 1 ? '' : 's'}`
  const some = (state) => notes.filter((m) => m.state === state).length
  const over = notes.filter(finished).length
  if (!kept.length) return ['cancelled', all]
  if (over === n) return some('failed') ? ['failed', some('failed') === n ? all : `${some('failed')} of ${n}`] : ['done', all]
  if (some('processing')) return ['processing', `${over + 1} of ${n}`]
  if (over) return ['done', `${over} of ${n}`]
  return [['sending', 'waiting'].find(some) || 'queued', all]
}

// The bar for annotations sent together. Pressed, it opens upwards, so the bar
// stays under the pointer, into a list with a cross on each one Claude hasn't
// started. Whether it's open is kept with the notes, for the reload that a
// code change brings.
function batchPill(notes) {
  const { batch, open } = notes[0]
  const [state, count] = progress(notes)
  const card = pill()
  css(card, { display: 'block', padding: '0', ...(open && { width: '340px', maxWidth: 'calc(100vw - 82px)' }) })
  if (open) {
    const list = make('div', { maxHeight: 'min(264px, calc(100vh - 140px))', overflow: 'auto', padding: '8px 0 0' }, card)
    list.setAttribute('role', 'list')
    for (const n of notes) {
      const row = make('div', { display: 'flex', alignItems: 'center', gap: '9px', height: '32px', padding: '0 17px 0 14px' }, list)
      row.setAttribute('role', 'listitem')
      row.title = [n.note, n.message].filter(Boolean).join('\n\n')
      const number = make('span', { flex: 'none', minWidth: '18px', padding: '0 4px', boxSizing: 'border-box', background: NUMBER, font: `700 11px/18px ${FONT}`, textAlign: 'center' }, row)
      number.textContent = n.number
      const text = make('span', { flex: '1', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, row)
      if (n.state !== 'queued') make('strong', { fontWeight: '600', marginRight: '6px', color: DOT[n.state] }, text).textContent = LABEL[n.state]
      text.append(words(n))
      if (!canCancel(n)) continue
      const drop = cross(row)
      drop.title = 'Cancel'
      drop.setAttribute('aria-label', `Cancel annotation ${n.number}`)
      drop.addEventListener('click', () => cancel(n))
    }
  }
  const bar = make('div', { display: 'flex', alignItems: 'center', height: '44px', paddingRight: '17px' }, card)
  const toggle = make('button', {
    flex: '1', display: 'flex', alignItems: 'center', gap: '8px', height: '100%', margin: '0', padding: '0 0 0 14px', border: '0', background: 'none',
    color: '#fff', font: `12px/1.3 ${FONT}`, textAlign: 'left', whiteSpace: 'nowrap', cursor: 'pointer'
  }, bar)
  toggle.type = 'button'
  toggle.setAttribute('aria-expanded', String(Boolean(open)))
  toggle.title = open ? 'Close the list' : 'See each annotation'
  const light = make('span', { flex: 'none', width: '8px', height: '8px', borderRadius: '50%', background: DOT[state] }, toggle)
  if (state === 'sending' || state === 'processing') pulse(light)
  const text = make('span', {}, toggle)
  make('strong', { fontWeight: '600', marginRight: '6px' }, text).textContent = LABEL[state]
  text.append(count)
  const arrow = make('span', { flex: 'none', marginLeft: 'auto', paddingLeft: '4px', color: 'rgba(255,255,255,.7)' }, toggle)
  arrow.innerHTML = `<svg width="10" height="6" viewBox="0 0 10 6" fill="none" stroke="currentColor" stroke-width="1.33" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="display:block"><path d="${open ? 'M1 1l4 4 4-4' : 'M1 5l4-4 4 4'}"/></svg>`
  toggle.addEventListener('click', () => {
    toggled = batch
    save(load().map((n) => (n.batch === batch ? { ...n, open: !open } : n)))
    render()
  })
  if (state !== 'cancelled' && notes.every((n) => finished(n) || n.state === 'cancelled')) {
    const close = cross(bar)
    css(close, { marginLeft: '8px' })
    close.setAttribute('aria-label', 'Dismiss')
    close.addEventListener('click', () => {
      save(load().filter((n) => n.batch !== batch))
      render()
    })
  }
  return card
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

// The notes by what they share a pill with: each alone, or the annotations
// sent together.
function grouped(list) {
  const groups = new Map()
  for (const n of list) {
    const key = n.batch || n.key
    groups.set(key, [...(groups.get(key) || []), n])
  }
  return [...groups].map(([key, notes]) => ({
    key, notes, state: notes.every((n) => finished(n) || n.state === 'cancelled') ? progress(notes)[0] : 'open'
  }))
}

// Done for long enough to go. An open list stays until it's closed.
const expired = ({ notes, state }) =>
  state === 'done' && !notes[0].open && Date.now() - Math.max(...notes.map((n) => n.doneAt || 0)) > KEEP

// The tray holds five pills. With more, the oldest done ones make room, then
// the newest open ones, since notes are worked through in order.
function fit(list) {
  const done = list.filter((g) => g.state === 'done' || g.state === 'cancelled')
  const failed = list.filter((g) => g.state === 'failed')
  const open = list.filter((g) => g.state === 'open')
  const out = [...done, ...open.reverse(), ...failed].slice(0, Math.max(0, list.length - 5))
  return { shown: list.filter((g) => !out.includes(g)), more: out.filter((g) => open.includes(g)).reduce((n, g) => n + g.notes.length, 0) }
}

function morePill(n) {
  const el = pill()
  el.textContent = `${n} more waiting their turn`
  return el
}

// Draws the pills. One whose contents are the same stays as it is, a new one
// grows out from the pencil, one that's done is drawn back into it, and the
// rest slide to their new places. The ones there when the page loads don't
// move: a page that reloads on every save would never be still.
function render() {
  const since = (at) => Date.now() - (at || 0)
  const current = load()
    .filter((n) => n.state !== 'cancelled' || since(n.doneAt) < BRIEF)
    .map(({ problem, problemAt, ...n }) => (problem && since(problemAt) < BRIEF ? { ...n, problem, problemAt } : n))
  const groups = grouped(current).filter((g) => !expired(g))
  const list = groups.flatMap((g) => g.notes)
  save(list)
  const edits = styles ? styles.edits() : []
  returnTexts(current)
  const wanted = []
  if (connection.pair) wanted.push(['pair', '', pairPill])
  else if (!connection.ok && list.some((n) => n.state === 'waiting')) wanted.push(['hint', '', hintPill])
  const { shown, more } = fit(groups)
  for (const { key, notes } of shown) {
    const sign = JSON.stringify(notes.map((n) => [n.key, n.id, n.state, n.note, n.message, n.problem, n.open]))
    wanted.push([key, sign, () => (notes[0].batch ? batchPill(notes) : notePill(notes[0]))])
  }
  if (more) wanted.push(['more', String(more), () => morePill(more)])
  if (edits.length) wanted.push(['styles', String(count(edits)), () => stylesPill(edits)])
  if (removed) wanted.push(['undo', removed.map((m) => m.key).join(), undoPill])
  if (marks.length) wanted.push(['marks', `${marks.length} ${elsewhere()}`, marksPill])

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
    if (row?.sign === sign) continue
    const el = build()
    // Drawn again, a list stays where it was scrolled, and the keyboard's focus
    // stays on the bar.
    const focused = row?.el.contains(document.activeElement)
    const scrolled = row?.el.querySelector('[role=list]')?.scrollTop
    if (row) row.el.replaceWith(el)
    else {
      fresh.push(el)
      tray.append(el)
    }
    rows.set(key, { el, sign })
    if (focused) el.querySelector('[aria-expanded]')?.focus({ preventScroll: true })
    if (scrolled) el.querySelector('[role=list]')?.scrollTo(0, scrolled)
    if (key === toggled) arrive(el, { from: 0.9, over: 0.012, origin: '0 100%', duration: 320 })
  }
  // Only when the order changed, since moving a pill takes the focus from it.
  const order = wanted.map(([key]) => rows.get(key).el)
  if ([...tray.children].filter((el) => !el.inert).some((el, i) => el !== order[i])) tray.append(...order)
  if (drawn) {
    for (const [key, { el }] of rows) if (tops.has(key) && key !== toggled) settle(el, tops.get(key) - (el.offsetTop - tray.offsetHeight))
    for (const el of fresh) arrive(el, { origin: '-32px 50%' })
  }
  toggled = null
  announce(groups)
  paintBadge(count(edits))
  poll(list)
}

// Tells a screen reader when a pill's state changes.
let live = null
const heard = new Map()
function announce(groups) {
  const news = []
  for (const { key, notes } of groups) {
    const [state, count] = notes[0].batch ? progress(notes) : [notes[0].state, words(notes[0])]
    const text = `${LABEL[state]} ${count}`
    if (heard.get(key) !== text && drawn) news.push(text)
    heard.set(key, text)
  }
  if (news.length) live.textContent = news.join('. ')
}

let sweep = 0
function poll(list) {
  clearTimeout(sweep)
  // Draws again while something in the tray is due to go.
  if (list.some((n) => n.state === 'done' || n.state === 'cancelled' || n.problem)) sweep = setTimeout(render, 1000)
  const open = list.filter((n) => n.id && (n.state === 'queued' || n.state === 'processing'))
  if (!open.length || timer) return
  timer = setTimeout(async () => {
    const ids = load().filter((n) => n.id && (n.state === 'queued' || n.state === 'processing')).map((n) => n.id)
    try {
      const res = await callWatch(`/status?ids=${ids.join(',')}`)
      const states = await res.json()
      save(load().map((n) => {
        const s = states[n.id]
        if (!s || s.state === 'queued' || s.state === n.state || n.state === 'cancelled') return n
        // Started, so it can't be called off, and its style changes stay sent.
        const { edits, ...rest } = n
        putBack.delete(n.key)
        return { ...rest, state: s.state, message: s.message || null, doneAt: s.state === 'done' || s.state === 'cancelled' ? Date.now() : n.doneAt }
      }))
    } catch {}
    timer = 0
    render()
  }, 2000)
}

function update(key, patch) {
  save(load().map((n) => (n.key === key ? { ...n, ...patch } : n)))
  render()
}

// The annotations added and not sent yet, in order: each has its `key`, the
// `note`, its `facts` and then `pictures`, `path` (the page it's on), `anchor`,
// `spot` (how to find that again), and `at`, its last place on the page. One
// that changes text has `text`, with the whole text `from` and `to`. They
// stay on the page as numbered boxes. They're saved as well, for this tab, so
// a reload brings them back, which a change to the code often causes.
let marks = []
let layer = null
let following = 0

// What a note about typed text says, with what the user adds after it. Claude
// follows the note, so the page's own words stay out of it, in `textChange`.
const TYPED = 'Change this text to what I typed, in textChange.'
const contents = (m) => ({ note: m.text ? `${TYPED} ${m.note}`.trim() : m.note, ...m.facts, ...(m.pictures || UNDRAWN) })

// How an annotation is named on the page and in the tray.
const describeText = ({ before, after }) =>
  after ? `Change the text "${clip(before, 80)}" to "${clip(after, 80)}"` : `Remove the text "${clip(before, 80)}"`
const nameOf = (m) => (m.text ? [describeText(m.text), m.note].filter(Boolean).join('. ') : m.note)

const hold = (list) =>
  outbox.put(list.map((m) => ({
    key: m.key, held: TAB, since: Date.now(), note: m.note, path: m.path, at: m.at, spot: m.spot, text: m.text, facts: m.facts, drawn: Boolean(m.pictures), payload: contents(m)
  })))

// The page an annotation is on: its path and query, and the hash where an app
// routes by it, like #/settings. Other hashes only scroll the page.
const here = () => window.location.pathname + window.location.search + (/^#[!/]/.test(window.location.hash) ? window.location.hash : '')

// An element's place in the page as a selector that matches only it, from the
// nearest id down. Null inside a shadow root.
function pathTo(el) {
  if (el.getRootNode() !== document) return null
  const steps = []
  for (let node = el; node; node = node.parentElement) {
    const id = node.id && `#${CSS.escape(node.id)}`
    if (id && document.querySelectorAll(id).length === 1) {
      steps.unshift(id)
      break
    }
    if (!node.parentElement) steps.unshift(':root')
    else steps.unshift(`${CSS.escape(node.localName)}:nth-child(${[...node.parentElement.children].indexOf(node) + 1})`)
  }
  return steps.join(' > ')
}

// Shows an annotation's new text on the page, when the text there is the one
// it was written for. A reload brings back the old text, so this runs again.
function putText(m) {
  const host = m.text && m.anchor?.host
  if (host?.isConnected && rawText(host) === m.text.from) m.wrote = writeText(textNodes(host), m.text.to)
}

function takeText(m) {
  if (m.wrote) takeBack(m.wrote)
  m.wrote = null
}

// Text stays changed on the page once it's sent, until Claude's change comes
// in. If the note is cancelled or fails, the old text returns.
const sentTexts = new Map()
function returnTexts(list) {
  for (const { key, state } of list) {
    const sent = sentTexts.get(key)
    if (!sent || !['cancelled', 'failed', 'done'].includes(state)) continue
    sentTexts.delete(key)
    if (state !== 'done') {
      // Changed again since, so that change now starts from what's in the code.
      const next = marks.find((m) => m.text && m.anchor?.host === sent.anchor?.host && m.text.from === sent.text.to)
      if (next) takeText(next)
      takeText(sent)
      if (next) {
        next.text = { ...next.text, from: sent.text.from, before: sent.text.before }
        next.facts.textChange = { before: next.text.before, after: next.text.after }
        const slice = find(next.anchor)
        if (slice) next.facts.elements = seeThrough(() => nodesIn(slice).slice(0, 16).map(details))
        // Changed back to what's in the code, so nothing is left to change.
        if (next.text.before === next.text.after) {
          outbox.remove(next.key)
          dropMarks([next])
          continue
        }
        putText(next)
        hold([next])
        drawMarks()
      }
    }
  }
}

// `el` and `text` are for one that changes text, and `old` is the annotation
// it replaces, whose number it keeps.
function addMark(slice, note, { el, text, old } = {}) {
  // Read while the page still has the old text, which is what's in the code.
  // The pictures come later, and show the new text.
  const { anchor, facts, pictures } = capture(slice, el)
  const at = { x: slice.x + window.scrollX, y: slice.y + window.scrollY, width: slice.width, height: slice.height }
  const { host, ...place } = anchor
  const selector = pathTo(host)
  const m = { key: old?.key || newKey(), note, facts, pictures: null, path: here(), anchor, spot: selector && { selector, ...place }, at, text }
  if (text) {
    putText(m)
    facts.textChange = { before: text.before, after: text.after }
  }
  if (old) marks[marks.indexOf(old)] = m
  else marks.push(m)
  hold([m])
  awaitPictures(m.key, pictures, (drawn) => {
    m.pictures = drawn
  })
  drawMarks()
  // Out from the corner, or inwards at the page's edge, where growing past its
  // size would make the page scroll sideways.
  arrive(m.tag, { origin: m.tag.style.right.startsWith('-') ? '0 0' : '100% 0' })
  render()
  live.textContent = `Annotation ${marks.indexOf(m) + 1} ${old ? 'changed' : 'added'}`
}

function restoreMarks(kept, open) {
  const mine = kept.filter((n) => n.held === TAB && n.facts).sort((a, b) => a.key.localeCompare(b.key))
  // One left by a tab that was closed goes after a day.
  for (const n of kept) if (n.held && n.held !== TAB && !open?.has(n.held) && Date.now() - n.since > 86400000) outbox.remove(n.key)
  if (!mine.length) return
  const back = mine.map(({ key, note, path, at, spot, text, facts, drawn, payload }) => {
    const { png, screenshot, captureError, screenshotError, captureLog } = payload
    return { key, note, path, at, spot, text, facts, anchor: null, pictures: drawn ? { png, screenshot, captureError, screenshotError, captureLog } : null }
  })
  marks = [...back, ...marks]
  drawMarks()
}

function dropMarks(list) {
  marks = marks.filter((m) => !list.includes(m))
  for (const m of list) {
    m.box.remove()
    m.box = m.sign = null
  }
  drawMarks()
  render()
}

// The annotations just removed, which Undo puts back for 6 seconds.
let removed = null
let forget = 0
function removeMarks(list) {
  removed = list
  clearTimeout(forget)
  forget = setTimeout(() => {
    removed = null
    render()
  }, BRIEF)
  dropMarks(list)
  for (const m of list) {
    takeText(m)
    outbox.remove(m.key)
  }
}

function undoPill() {
  const row = pill()
  css(row, { padding: '5px 6px 5px 17px' })
  make('span', { marginRight: '4px' }, row).textContent = removed.length === 1 ? 'Annotation removed' : `${removed.length} annotations removed`
  css(textButton(row, 'Undo', () => {
    clearTimeout(forget)
    marks = [...marks, ...removed].sort((a, b) => a.key.localeCompare(b.key))
    removed.forEach(putText)
    hold(removed)
    removed = null
    drawMarks()
    render()
  }), { height: '32px', padding: '0 14px', borderRadius: '16px' })
  return row
}

// Each annotation goes as a note of its own, so each gets its own status, and
// says which of how many it is. In order, so they're worked through that way.
// Saving them to be sent replaces what was held, so a reload finds each one
// either still on the page or on its way.
function sendMarks() {
  const batch = marks
  for (const m of batch) if (m.wrote) sentTexts.set(m.key, m)
  dropMarks(batch)
  const of = batch.length
  post(
    batch.map((m, i) => ({
      key: m.key, label: nameOf(m), drawn: Boolean(m.pictures), payload: { ...contents(m), ...(of > 1 && { annotation: { number: i + 1, of } }) }
    })),
    (i) => (of > 1 ? { batch: batch[0].key, number: i + 1 } : {})
  )
}

// The boxes sit in a layer in the page's own coordinates, so they scroll with
// it, and are moved each frame if what they're on has moved, like in a list
// that scrolls by itself. The number hangs off the bottom right corner, or
// sits inside it where there's no room.
function drawMarks() {
  layer = layer || make('div', { position: 'absolute', left: '0', top: '0', width: '0', height: '0', zIndex: Z - 2 }, document.documentElement)
  marks.forEach((m, i) => {
    if (!m.box) {
      // An inset shadow, not a border, so the number is placed from the edge
      // itself. Browsers round a border's width.
      m.box = make('div', { position: 'absolute', boxShadow: `inset 0 0 0 1.5px ${NUMBER}`, background: 'rgba(10,132,255,.08)', pointerEvents: 'none' }, layer)
      // In order, which is how the Tab key goes through them.
      layer.insertBefore(m.box, marks.slice(i + 1).find((next) => next.box)?.box || null)
      m.tag = make('button', {
        position: 'absolute', minWidth: '24px', height: '24px', margin: '0', padding: '0 6px', boxSizing: 'border-box', border: '0', borderRadius: '0',
        background: NUMBER, color: '#fff', font: `700 13px/24px ${FONT}`, textAlign: 'center', cursor: 'pointer', pointerEvents: 'auto'
      }, m.box)
      m.tag.type = 'button'
      m.tag.addEventListener('click', () => edit(m))
    }
    m.tag.textContent = i + 1
    m.tag.title = nameOf(m) || '(no note)'
    m.tag.setAttribute('aria-label', `Edit annotation ${i + 1}: ${m.tag.title}`)
  })
  cancelAnimationFrame(following)
  follow()
}

// Where an annotation is in the window. After a reload, or when the framework
// has replaced the element, it's looked for again twice a second.
function placeOf(m) {
  const now = performance.now()
  if (!m.anchor?.host.isConnected && m.spot && m.path === here() && !(now - m.looked < 500)) {
    m.looked = now
    const { selector, ...place } = m.spot
    const host = document.querySelector(selector)
    m.anchor = host && { host, ...place }
    putText(m)
  }
  const found = m.anchor && find(m.anchor)
  // An element left without text can have no size, but its number needs a place.
  if (found && m.text && !m.text.after && (!found.width || !found.height) && m.anchor.host.getClientRects().length) {
    return { ...found, width: found.width || m.at.width || 24, height: found.height || m.at.height || 24 }
  }
  return found || { ...m.at, x: m.at.x - window.scrollX, y: m.at.y - window.scrollY }
}

const elsewhere = () => marks.filter((m) => m.path !== here()).length

// Where a number goes: hanging off its corner, or beside the numbers already
// there, to the right while there's room and otherwise to the left.
function clear(x, y, size, taken, width) {
  const free = (at) => !taken.some((t) => at < t.x + t.size && t.x < at + size && Math.abs(t.y - y) < 24)
  const next = (step) => {
    let at = x
    while (!free(at) && at >= 0 && at + size <= width) at += step
    return free(at) && at >= 0 && at + size <= width ? at : null
  }
  return next(size) ?? next(-size) ?? x
}

let shownPath = ''

function follow() {
  if (!marks.length) return
  const origin = layer.getBoundingClientRect()
  const root = document.documentElement
  const bottom = Math.max(root.offsetHeight, window.innerHeight)
  const taken = []
  const path = here()
  if (shownPath !== path) {
    shownPath = path
    render() // the pill counts the ones on other pages
  }
  for (const m of marks) {
    const r = placeOf(m)
    const shown = m.path === path && r.width > 0 && r.height > 0
    if (shown) m.at = { ...r, x: r.x + window.scrollX, y: r.y + window.scrollY }
    const size = m.tag.offsetWidth || 24
    const style = {
      display: shown ? 'block' : 'none',
      left: `${r.x - origin.left}px`, top: `${r.y - origin.top}px`, width: `${r.width}px`, height: `${r.height}px`
    }
    const right = r.x + r.width
    const inside = r.y + window.scrollY + r.height + 24 > bottom
    const y = r.y + r.height - (inside ? 24 : 0)
    const x = clear(right + size > root.clientWidth ? right - size : right, y, size, taken, root.clientWidth)
    if (shown) taken.push({ x, y, size })
    const tag = { right: `${right - x - size}px`, bottom: inside ? '0' : '-24px' }
    const sign = JSON.stringify([style, tag])
    if (sign === m.sign) continue
    m.sign = sign
    css(m.box, style)
    css(m.tag, tag)
  }
  following = requestAnimationFrame(follow)
}

function marksPill() {
  const row = pill()
  css(row, { padding: '5px 6px 5px 17px' })
  const text = make('strong', { fontWeight: '600', marginRight: '4px' }, row)
  const away = elsewhere()
  text.textContent = `${marks.length} annotation${marks.length === 1 ? '' : 's'}`
  if (away) make('span', { marginRight: '4px' }, row).textContent = away === marks.length ? 'on another page' : `${away} on another page`
  const big = { height: '32px', padding: '0 14px', borderRadius: '16px' }
  css(textButton(row, 'Clear', () => removeMarks(marks)), big)
  css(textButton(row, marks.length > 1 ? 'Send all' : 'Send', () => {
    stop?.()
    sendMarks()
  }), big)
  return row
}

// The box to type a note in, by the slice it's about. `actions` are its
// buttons. Enter does the one numbered `enter`, and Cmd or Ctrl+Enter the last.
const COMMAND = /Mac|iP/.test(navigator.platform) ? 'Cmd' : 'Ctrl'
function noteForm(rect, { text = '', placeholder, actions, enter = actions.length - 1 }) {
  const form = make('div', { position: 'fixed', zIndex: Z + 2, width: '300px', padding: '14px', boxSizing: 'border-box' })
  glass(form, { ...PANE, radius: 22 })
  arrive(form, { from: 0.85, over: 0.012, origin: '0 0' })
  const below = rect.y + rect.height + 140 < window.innerHeight
  css(form, {
    left: `${Math.max(8, Math.min(rect.x, window.innerWidth - 316))}px`,
    top: `${Math.max(8, below ? rect.y + rect.height + 8 : rect.y - 120)}px`
  })
  const area = make('textarea', {
    width: '100%', height: '72px', boxSizing: 'border-box', resize: 'none', border: '0', outline: 'none',
    background: 'transparent', color: '#fff', font: `14px/1.4 ${FONT}`
  }, form)
  area.placeholder = placeholder
  area.setAttribute('aria-label', 'What should change?')
  area.value = text
  area.focus()
  const row = make('div', { display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '4px' }, form)
  for (const [label, act] of actions) {
    const el = textButton(row, label, () => act(area.value.trim()))
    css(el, { height: '30px', padding: '0 14px', borderRadius: '15px', fontSize: '13px' })
    el.addEventListener('mouseenter', () => css(el, { background: 'rgba(255,255,255,.18)' }))
    el.addEventListener('mouseleave', () => css(el, { background: 'rgba(255,255,255,.1)' }))
  }
  area.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || composing(event)) return
    event.preventDefault()
    actions[event.metaKey || event.ctrlKey ? actions.length - 1 : enter][1](area.value.trim())
  })
  return form
}

const onEscape = (then) => {
  const onKey = (event) => {
    if (event.key !== 'Escape' || event.repeat || composing(event)) return
    event.preventDefault()
    // A dialog on the page would close as well.
    event.stopPropagation()
    swallowRelease('Escape')
    then()
  }
  window.addEventListener('keydown', onKey, true)
  return () => window.removeEventListener('keydown', onKey, true)
}

// Ends the slice or the edit under way, if there is one.
let stop = null

// Pressing an annotation's number opens its note again.
function edit(m) {
  const slicing = Boolean(stop?.slicing)
  stop?.()
  closeStyles()
  const shade = make('div', { position: 'fixed', inset: '0', zIndex: Z + 1, background: 'rgba(0,0,0,.18)' })
  const done = () => {
    stop()
    if (slicing) start()
    m.tag?.isConnected && m.tag.focus({ preventScroll: true })
  }
  const form = noteForm(placeOf(m), {
    text: m.note,
    placeholder: m.text ? 'Anything to add about this text? Enter saves, Esc cancels.' : 'What should change? Enter saves, Esc cancels.',
    actions: [
      ['Remove', () => {
        removeMarks([m])
        done()
      }],
      ['Save', (note) => {
        m.note = note
        hold([m])
        drawMarks()
        done()
      }]
    ]
  })
  const unlisten = onEscape(done)
  shade.addEventListener('click', done)
  stop = () => {
    stop = null
    shade.remove()
    leave(form, { origin: '0 0', to: 0.7 })
    unlisten()
  }
  stop.slicing = slicing // to go back to, also from another annotation
  paintButton()
}

// Without a terminal the slice still works, and a line at the top says where
// the note will go.
function noTerminal() {
  if (connection.ok) return null
  const banner = make('div', {
    position: 'fixed', top: '14px', left: '50%', transform: 'translateX(-50%)', zIndex: Z + 2, padding: '8px 14px',
    color: '#fff', font: `13px/1.35 ${FONT}`,
    pointerEvents: 'none', maxWidth: 'calc(100vw - 28px)', textAlign: 'center'
  })
  glass(banner, { ...PANE, radius: 18 })
  banner.textContent = 'No terminal connected yet. Your note will wait until you run /taglio in Claude Code.'
  return banner
}

// A square beside the text being edited, the size of an annotation's number,
// or larger for a finger.
function square(label, path, color, onClick) {
  const size = window.matchMedia('(pointer: coarse)').matches ? 40 : 24
  const el = make('button', {
    position: 'fixed', zIndex: Z + 2, width: `${size}px`, height: `${size}px`, margin: '0', padding: '0', border: '0', borderRadius: '0',
    display: 'grid', placeItems: 'center', background: color, color: '#fff', cursor: 'pointer'
  })
  el.type = 'button'
  el.title = label
  el.setAttribute('aria-label', label)
  el.innerHTML = `<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true" style="display:block"><path d="${path}"/></svg>`
  el.addEventListener('click', onClick)
  return el
}

// With the pencil on, a drag slices and a click on some text lets you type on
// it. The pointer says which: a text cursor and an outline over text, and a
// cross elsewhere. A click where there's no text slices that element.
//
// The tick, or Enter, keeps typed text as an annotation. The cross, or Esc,
// puts the old text back. Either way the pencil stays on.
function start() {
  if (stop) return
  closeStyles()
  check()
  // Under the pencil, the tray and the annotations, so those can be pressed
  // between slices, and over them during a drag and while something is typed.
  const shade = make('div', { position: 'fixed', inset: '0', zIndex: Z - 2, cursor: 'crosshair', background: 'rgba(0,0,0,.18)', touchAction: 'none' })
  const box = make('div', { position: 'fixed', zIndex: Z + 1, border: `1.5px solid ${BLUE}`, background: 'rgba(10,132,255,.08)', display: 'none', pointerEvents: 'none', borderRadius: '2px' })
  // Dotted until the change is kept, when the annotation's solid box takes over.
  const outline = make('div', { position: 'fixed', zIndex: Z + 1, outline: `2px dotted ${NUMBER}`, display: 'none', pointerEvents: 'none' })
  const banner = noTerminal()
  let from = null // where a press began
  let form = null
  let over = null // the text under the pointer
  let typing = null
  let frame = 0
  let ignore = false // the click that follows a drag, or that ends the typing
  let refocus = null // the number of what was just added

  const finish = () => {
    if (typing) drop()
    stop = null
    cancelAnimationFrame(frame)
    shade.remove()
    box.remove()
    outline.remove()
    banner?.remove()
    if (form) leave(form, { origin: '0 0', to: 0.7 })
    unlisten()
    paintButton()
  }
  const unlisten = onEscape(() => (typing ? drop() : finish()))
  stop = finish
  stop.slicing = true
  paintButton()

  const ask = (rect) => {
    const all = marks.length + 1
    hover(null)
    shade.style.zIndex = Z + 1
    shade.style.cursor = 'default'
    banner?.remove()
    css(box, { display: 'block', left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.width}px`, height: `${rect.height}px` })
    form = noteForm(rect, {
      placeholder: `What should change? ${all > 1 ? `Enter adds, ${COMMAND}+Enter sends all ${all}` : 'Enter sends'}, Esc cancels.`,
      enter: all > 1 ? 0 : 1,
      actions: [
        ['Add', (note) => {
          finish()
          addMark(rect, note)
          start()
        }],
        [all > 1 ? `Send all ${all}` : 'Send', (note) => {
          finish()
          if (all > 1) {
            addMark(rect, note)
            sendMarks()
          } else send(rect, note)
        }]
      ]
    })
  }

  const elementAt = (event) => seeThrough(() => document.elementFromPoint(event.clientX, event.clientY))

  // Follows the text as it's typed or scrolled, and leaves a hole in the shade
  // over it, so a click there moves the caret.
  const place = () => {
    frame = 0
    const el = typing ? typing.el : over
    if (typing && !el.isConnected) return drop()
    if (!el) return css(outline, { display: 'none' })
    const r = el.getBoundingClientRect()
    const [left, top, right, bottom] = [r.left - 3, r.top - 3, r.right + 3, r.bottom + 3]
    css(outline, { display: 'block', left: `${left}px`, top: `${top}px`, width: `${right - left}px`, height: `${bottom - top}px` })
    if (typing) {
      const size = typing.keep.offsetWidth
      const width = document.documentElement.clientWidth
      const x = Math.max(0, Math.min(right, width - size * 2))
      const y = bottom + size <= window.innerHeight ? bottom : Math.max(0, top - size)
      css(typing.keep, { left: `${x}px`, top: `${y}px` })
      css(typing.discard, { left: `${x + size}px`, top: `${y}px` })
      shade.style.clipPath = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${left}px ${top}px, ${left}px ${bottom}px, ${right}px ${bottom}px, ${right}px ${top}px, ${left}px ${top}px)`
    }
    frame = requestAnimationFrame(place)
  }
  const follow = () => {
    cancelAnimationFrame(frame)
    place()
  }
  const hover = (el) => {
    if (over === el) return
    over = el
    shade.style.cursor = el ? 'text' : 'crosshair'
    follow()
  }

  // Ends the typing, with the old text back on the page.
  const close = () => {
    const { el, session, keep, discard } = typing
    const focused = [keep, discard].includes(document.activeElement) || el.contains(document.activeElement)
    const typed = session.end()
    typing = over = null
    refocus = null
    for (const part of [tray, button, layer]) if (part) part.inert = false
    // The keyboard's focus goes on to the number, or to the pencil.
    if (focused) queueMicrotask(() => (refocus?.isConnected ? refocus : button).focus({ preventScroll: true }))
    keep.remove()
    discard.remove()
    css(shade, { clipPath: '', zIndex: Z - 2, cursor: 'crosshair' })
    follow()
    return typed
  }
  const drop = () => {
    const { mark } = typing
    close()
    if (mark) putText(mark)
  }
  const keep = () => {
    const { el, mark } = typing
    const to = close()
    if (!el.isConnected) return
    // Text changed a second time is still one change from what's in the code.
    if (mark) takeText(mark)
    const from = mark ? mark.text.from : rawText(el)
    const before = readText(el)
    const trial = writeText(textNodes(el), to)
    const text = { from, to: rawText(el), before, after: readText(el) }
    takeBack(trial)
    const same = text.before === text.after
    if (mark && (same || text.to === mark.text.to)) return same ? removeMarks([mark]) : putText(mark)
    if (same) return
    if (mark) {
      mark.box?.remove()
      mark.box = null
    }
    addMark(el.getBoundingClientRect(), mark ? mark.note : '', { el, text, old: mark })
    refocus = marks.find((m) => m.text === text).tag
  }
  const open = (el, x, y) => {
    const mark = marks.find((m) => m.wrote && m.anchor?.host === el)
    css(shade, { zIndex: Z + 1, cursor: 'default' })
    banner?.remove()
    typing = {
      el,
      mark,
      keep: square('Add this change', 'M1.5 6.5l3 3 6-7', NUMBER, keep),
      discard: square('Discard this change', 'M2 2l8 8M10 2l-8 8', '#48484a', drop),
      session: seeThrough(() => typeOn(el, { x, y, onKey, isOurs: (node) => Boolean(node.closest?.('[data-taglio]')), onPageChange }))
    }
    // The Tab key goes between the text and its two squares, and the tray's
    // Send would leave out what's being typed.
    for (const part of [tray, button, layer]) if (part) part.inert = true
    const squares = [typing.keep, typing.discard]
    squares.forEach((from, i) => from.addEventListener('keydown', (event) => {
      if (event.key !== 'Tab') return
      event.preventDefault()
      const to = squares[i + (event.shiftKey ? -1 : 1)] || el
      to.focus({ preventScroll: true })
    }))
    live.textContent = 'Type the new text. Enter adds the change, Escape discards it.'
    follow()
    arrive(typing.keep, { origin: '0 0' })
    arrive(typing.discard, { origin: '0 0' })
  }
  const onPageChange = () => {
    if (!typing) return
    drop()
    live.textContent = 'The page changed this text, so the typing ended'
  }
  const onKey = (event) => {
    if (composing(event)) return false
    if (event.key === 'Tab') (event.shiftKey ? typing.discard : typing.keep).focus({ preventScroll: true })
    else if (event.key !== 'Enter') return false
    else {
      swallowRelease('Enter')
      keep()
      if ((event.metaKey || event.ctrlKey) && marks.length) {
        finish()
        sendMarks()
      }
    }
    return true
  }

  // Pointer events, so a finger drags as a mouse does. Only the first finger.
  shade.addEventListener('pointerdown', (event) => {
    event.preventDefault()
    if (form || from || !event.isPrimary || event.button) return
    ignore = false
    if (typing) {
      // Something is typed, so ask for the tick or the cross.
      if (typing.session.changed()) {
        for (const el of [typing.keep, typing.discard]) arrive(el, { from: 0.7, origin: '0 0' })
        ignore = true
        return
      }
      drop()
      // A press beside the text only ends the typing, unless it's on other text.
      ignore = !editable(elementAt(event))
    }
    shade.setPointerCapture(event.pointerId)
    from = { x: event.clientX, y: event.clientY }
  })
  const letGo = () => {
    if (!from) return
    from = null
    ignore = true
    shade.style.zIndex = Z - 2
    box.style.display = 'none'
  }
  shade.addEventListener('pointermove', (event) => {
    if (form || typing || !event.isPrimary) return
    // Released where the browser couldn't tell, like in another app.
    if (from && event.pointerType === 'mouse' && !event.buttons) letGo()
    if (!from) return event.pointerType === 'touch' ? undefined : hover(editable(elementAt(event)))
    const width = Math.abs(event.clientX - from.x)
    const height = Math.abs(event.clientY - from.y)
    if (!from.drag && width < 8 && height < 8) return
    if (!from.drag) {
      from.drag = true
      hover(null)
      css(shade, { zIndex: Z + 1, cursor: 'crosshair' })
    }
    css(box, { display: 'block', left: `${Math.min(from.x, event.clientX)}px`, top: `${Math.min(from.y, event.clientY)}px`, width: `${width}px`, height: `${height}px` })
  })
  // The system took the finger over, for a gesture of its own.
  shade.addEventListener('pointercancel', letGo)
  shade.addEventListener('pointerup', (event) => {
    if (!from || !event.isPrimary) return
    const { x, y, drag } = from
    from = null
    if (!drag) return // the click comes next
    ignore = true
    const width = Math.abs(event.clientX - x)
    const height = Math.abs(event.clientY - y)
    // Dragged back to where it began, so there's nothing in it.
    if (width < 8 && height < 8) {
      css(box, { display: 'none' })
      css(shade, { zIndex: Z - 2 })
      return
    }
    ask({ x: Math.min(x, event.clientX), y: Math.min(y, event.clientY), width, height })
  })
  // A click rather than pointerup, which is when a phone lets the keyboard open.
  shade.addEventListener('click', (event) => {
    if (ignore || form || typing) return
    const el = elementAt(event)
    const text = editable(el)
    if (text) return open(text, event.clientX, event.clientY)
    if (!el) return
    const { x, y, width, height } = el.getBoundingClientRect()
    ask({ x, y, width, height })
  })
  // Pressing beside the text leaves the caret where it is.
  shade.addEventListener('mousedown', (event) => typing && event.preventDefault())
}

function send(slice, note) {
  const key = newKey()
  const { facts, pictures } = capture(slice)
  post([{ key, drawn: false, payload: { note, ...facts, ...UNDRAWN } }])
  awaitPictures(key, pictures)
}

export function mount({ port = 4519, server } = {}) {
  if (button) return
  SERVER = server || watchAt(port)
  const local = `http://localhost:${port}`
  ELSEWHERE = server || SERVER === local ? null : local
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
  // On, it turns white with a magenta ring, and the pencil becomes a cross.
  lit = make('span', {
    position: 'absolute', inset: '0', borderRadius: '50%', display: 'grid', placeItems: 'center', background: '#fff', color: '#c4119f',
    boxShadow: '0 0 0 3px #ff3ed6', opacity: '0',
    transition: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'opacity 140ms' : 'scale 320ms cubic-bezier(.3, 1.5, .5, 1), rotate 320ms cubic-bezier(.3, 1.3, .5, 1), opacity 140ms'
  }, button)
  lit.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M2.5 2.5l11 11M13.5 2.5l-11 11"/></svg>'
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
    if (stop) stop()
    else if (panel) closeStyles()
    else if (styles.edits().length) openStyles()
    else start()
  })
  // A pill is as tall as the pencil, and the lowest one is level with it. More
  // stack upwards.
  tray = make('div', {
    position: 'fixed', left: '68px', bottom: '14px', zIndex: Z - 1, display: 'flex', flexDirection: 'column',
    alignItems: 'flex-start', gap: '6px', pointerEvents: 'none'
  })
  live = make('div', { position: 'fixed', width: '1px', height: '1px', overflow: 'hidden', clipPath: 'inset(50%)', whiteSpace: 'nowrap' })
  live.setAttribute('role', 'status')
  paintButton()
  render()
  watchStyles()
  drawn = true
  ready = claimTab().then(recover).catch((error) => console.warn('[taglio] could not restore', error))
  flush()
  watchConnection()
  window.addEventListener('keydown', (event) => {
    if (!event.altKey || !event.shiftKey || event.code !== 'KeyS') return
    event.preventDefault()
    start()
  })
}
