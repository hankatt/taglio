// Editing the page's own text in place, for the overlay. You type
// on the element itself. Afterwards every node goes back to where it was and
// only the text in it is changed, since React and other frameworks hold on to
// the nodes they made, and fail when one has been removed.

// The text nodes in `el`, in order, without the code in a script or style.
export function textNodes(el) {
  const out = []
  for (const node of el.childNodes) {
    if (node.nodeType === 3) out.push(node)
    else if (node.nodeType === 1 && !/^(script|style|template)$/i.test(node.localName)) out.push(...textNodes(node))
  }
  return out
}

export const rawText = (el) => textNodes(el).map((node) => node.data).join('')

// The text as it reads on the page: spaces and line ends in the HTML's source
// as one space, and a line for each <br>. Text that keeps its spaces, like code
// in a <pre>, is left as it is.
export function readText(el) {
  const parts = (node) =>
    [...node.childNodes].map((child) => {
      if (child.nodeType === 3) return child.data
      if (child.nodeType !== 1 || /^(script|style|template)$/i.test(child.localName)) return ''
      return child.localName === 'br' ? '\u2028' : parts(child)
    }).join('')
  if (/^(pre|break-spaces)|preserve/.test(getComputedStyle(el).whiteSpace)) return parts(el).replace(/\u2028/g, '\n')
  return parts(el).replace(/[ \t\r\n\f]+/g, ' ').replace(/ ?\u2028 ?/g, '\n').trim()
}

// The one stretch that differs: `before` from `start` to `end` is now `text`.
// A browser types some spaces as non-breaking ones, which become plain unless
// there was one in what they replace.
export function difference(before, after) {
  const most = Math.min(before.length, after.length)
  let start = 0
  while (start < most && before[start] === after[start]) start++
  let tail = 0
  while (tail < most - start && before.at(-1 - tail) === after.at(-1 - tail)) tail++
  const end = before.length - tail
  const text = after.slice(start, after.length - tail)
  return { start, end, text: before.slice(start, end).includes('\u00a0') ? text : text.replace(/\u00a0/g, ' ') }
}

// Changes the text in `nodes` to `after`, touching only the nodes where it
// differs. New text goes in the node where the change starts. Returns what it
// changed, as [node, before, after], for `takeBack`.
export function writeText(nodes, after) {
  const { start, end, text } = difference(nodes.map((node) => node.data).join(''), after)
  const wrote = []
  let at = 0
  let placed = false
  for (const node of nodes) {
    const was = node.data
    const from = Math.max(0, start - at)
    const to = Math.min(was.length, end - at)
    const here = !placed && (end > start ? start < at + was.length : start <= at + was.length)
    at += was.length
    if (!here && to <= from) continue
    const now = was.slice(0, from) + (here ? text : '') + was.slice(Math.max(from, to))
    placed = placed || here
    if (now === was) continue
    node.data = now
    wrote.push([node, was, now])
  }
  return wrote
}

// Leaves alone what the page itself has changed since.
export function takeBack(wrote) {
  for (const [node, was, now] of wrote) if (node.data === now) node.data = was
}

const ownText = (el) => [...el.childNodes].some((node) => node.nodeType === 3 && node.data.trim())

// The element whose text is edited for a press on `el`: `el` itself when it
// has text of its own, or the sentence it's part of when it's a word or link
// in one. Null where there's no text, or where the page has its own typing.
export function editable(el) {
  if (!(el instanceof HTMLElement) || el === document.body || el === document.documentElement || !ownText(el)) return null
  if (el.closest('input, textarea, select, option, :disabled, [data-taglio]') || el.isContentEditable) return null
  while (el.parentElement && el.parentElement !== document.body && getComputedStyle(el).display === 'inline' && ownText(el.parentElement)) el = el.parentElement
  return el
}

// Puts the caret in `el` at a point in the window, or at the end of its text.
function placeCaret(el, x, y) {
  const spot = document.caretPositionFromPoint?.(x, y)
  let range = spot ? document.createRange() : document.caretRangeFromPoint?.(x, y)
  if (spot) range.setStart(spot.offsetNode, spot.offset)
  if (!range || !el.contains(range.startContainer)) {
    range = document.createRange()
    range.selectNodeContents(el)
    range.collapse(false)
  }
  const selection = window.getSelection()
  selection.removeAllRanges()
  selection.addRange(range)
}

// What the page would otherwise hear while you type, and take as a shortcut or
// a press on the button you're editing.
const HEARD = [
  'keydown', 'keypress', 'keyup', 'beforeinput', 'input', 'paste', 'drop', 'dragstart', 'click', 'dblclick', 'auxclick', 'mousedown', 'mouseup',
  'pointerdown', 'pointerup', 'touchstart', 'touchend'
]

// Keeps the rest of a key press from the page, when it began in the overlay: its
// repeats while it's held, and its release.
export function swallowRelease(key) {
  const done = () => {
    window.removeEventListener('keyup', up, true)
    window.removeEventListener('keydown', down, true)
  }
  const up = (event) => {
    if (event.key !== key) return
    event.stopPropagation()
    done()
  }
  // macOS reports no release while Cmd is held, so the next press ends it.
  const down = (event) => {
    if (!event.repeat || event.key !== key) return done()
    event.stopPropagation()
    event.preventDefault()
  }
  window.addEventListener('keyup', up, true)
  window.addEventListener('keydown', down, true)
}

// Whether a key belongs to an input method, like one for Japanese. Safari only
// says so by the key's code for the Enter that picks a word.
export const composing = (event) => event.isComposing || event.keyCode === 229

// Makes `el` a place to type, with the caret at (x, y). `onKey` gets each key
// first, and returns true for one it has handled. `end` puts the page back as
// it was and returns what the text had become. `isOurs` tells the overlay's own
// elements. If the page changes the text while you type, its change is kept and
// `onPageChange` runs.
export function typeOn(el, { x, y, onKey, isOurs, onPageChange }) {
  const nodes = textNodes(el)
  const texts = nodes.map((node) => node.data)
  const before = texts.join('')
  const children = new Map([el, ...el.querySelectorAll('*')].map((node) => [node, [...node.childNodes]]))
  const attributes = ['contenteditable', 'spellcheck'].map((name) => [name, el.getAttribute(name)])
  const styles = ['outline', 'cursor', 'user-select', '-webkit-user-select'].map((name) => [name, el.style.getPropertyValue(name), el.style.getPropertyPriority(name)])
  const styled = el.hasAttribute('style')

  // Typing changes the nodes just before its `input` event. Any other change is
  // the page's, and goes into what `end` puts back.
  let ours = false
  const pageChanged = (records) => {
    if (ours) return
    for (const { type, target, addedNodes, removedNodes, previousSibling, nextSibling } of records) {
      if (type === 'characterData') {
        const i = nodes.indexOf(target)
        if (i >= 0) texts[i] = target.data
        continue
      }
      const list = children.get(target)
      if (!list) continue
      for (const node of removedNodes) if (list.includes(node)) list.splice(list.indexOf(node), 1)
      const after = list.indexOf(previousSibling)
      const before = list.indexOf(nextSibling)
      list.splice(after >= 0 ? after + 1 : before >= 0 ? before : list.length, 0, ...addedNodes)
    }
    if (records.length) onPageChange()
  }
  const observer = new MutationObserver(pageChanged)

  const insert = (text) => {
    ours = true
    document.execCommand('insertText', false, text.replace(/\s*[\r\n]+\s*/g, ' '))
    observer.takeRecords()
    ours = false
  }
  const hear = (event) => {
    if (!(event.target instanceof Node)) return
    if (!el.contains(event.target)) {
      // Something else on the page that lies over the text.
      if (event.isTrusted && /^(pointer|mouse|touch|click|dblclick|auxclick)/.test(event.type) && !isOurs(event.target)) {
        event.stopPropagation()
        if (!/^(pointer|touch)/.test(event.type)) event.preventDefault()
      }
      return
    }
    // From before a key's change until after it, since the observer can run in
    // between, when the page listens for `input` as well.
    if (event.type === 'beforeinput') {
      ours = true
      setTimeout(() => (ours = false))
    } else if (event.type === 'input') {
      observer.takeRecords()
      ours = false
    }
    event.stopPropagation()
    if (event.type === 'keydown') {
      if (onKey(event)) event.preventDefault()
      // A button takes the space bar as a press, and types nothing.
      else if (event.key === ' ' && !composing(event) && el.closest('button, summary')) {
        event.preventDefault()
        insert(' ')
      }
    } else if (event.type === 'keyup') {
      if (event.key === ' ') event.preventDefault()
    } else if (event.type === 'beforeinput') {
      if (/^(insertParagraph|insertLineBreak|format)/.test(event.inputType)) event.preventDefault()
    } else if (event.type === 'paste') {
      event.preventDefault()
      insert(event.clipboardData?.getData('text/plain') || '')
    } else if (/^(click|auxclick|drop|dragstart)$/.test(event.type)) event.preventDefault()
  }

  try {
    el.contentEditable = 'plaintext-only'
  } catch {
    el.contentEditable = 'true' // Firefox before 136
  }
  el.spellcheck = false
  el.style.setProperty('outline', 'none', 'important')
  el.style.setProperty('cursor', 'text', 'important')
  el.style.setProperty('user-select', 'text', 'important')
  el.style.setProperty('-webkit-user-select', 'text', 'important')
  for (const type of HEARD) window.addEventListener(type, hear, true)
  el.focus({ preventScroll: true })
  placeCaret(el, x, y)
  observer.observe(el, { childList: true, characterData: true, subtree: true })

  return {
    changed: () => rawText(el) !== before,
    end() {
      for (const type of HEARD) window.removeEventListener(type, hear, true)
      const typed = rawText(el)
      observer.disconnect()
      if (el.contains(document.activeElement)) document.activeElement.blur()
      window.getSelection().removeAllRanges()
      for (const [name, value] of attributes) value === null ? el.removeAttribute(name) : el.setAttribute(name, value)
      for (const [name, value, priority] of styles) value ? el.style.setProperty(name, value, priority) : el.style.removeProperty(name)
      if (!styled && !el.style.length) el.removeAttribute('style')
      // Also when the text reads the same, since retyping it makes new nodes.
      for (const [node, list] of children) {
        if (list.length !== node.childNodes.length || list.some((child, i) => child !== node.childNodes[i])) node.replaceChildren(...list)
      }
      nodes.forEach((node, i) => {
        if (node.data !== texts[i]) node.data = texts[i]
      })
      return typed
    }
  }
}
