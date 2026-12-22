// Finds the CSS you change in the browser's inspector, so it can be sent like
// a note instead of typed out or screenshotted.
//
// An edit in the Styles panel changes the page's own stylesheet rules, so the
// page can read it back. Each rule is remembered as it was when first seen,
// and every scan compares it with how it is now. The memory is kept per rule
// object, so a stylesheet the dev server replaces after a save starts fresh
// and its new values don't look like edits.
//
// Edits outlive the rule they were made on: a hot reload or a page reload
// throws them away on the page, but they stay listed, in sessionStorage,
// until they're sent, dismissed, or the code has caught up with them.
//
// What it can't see: element.style, which scripts change all the time, rules
// added with the inspector's + button, which Chrome keeps from the page, and
// stylesheets from other sites. It can't tell a script that rewrites a rule
// from a person who does.

// 'padding: 8px; color: red !important' as [['padding', '8px'], ...]. A
// semicolon inside brackets or quotes, as in a data URL, doesn't split.
export function declarations(cssText) {
  const out = new Map()
  let depth = 0
  let quote = null
  let from = 0
  const take = (end) => {
    const text = cssText.slice(from, end)
    const colon = text.indexOf(':')
    if (colon > 0) out.set(text.slice(0, colon).trim(), text.slice(colon + 1).trim())
    from = end + 1
  }
  for (let i = 0; i < cssText.length; i++) {
    const c = cssText[i]
    if (c === '\\') i++
    else if (quote) quote = c === quote ? null : quote
    else if (c === '"' || c === "'") quote = c
    else if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') depth--
    else if (c === ';' && depth === 0) take(i)
  }
  take(cssText.length)
  return out
}

// What differs between two declaration blocks. `before` is null for a
// property that was added, `after` for one that was removed or unticked.
export function compare(before, after) {
  const a = declarations(before)
  const b = declarations(after)
  return [...new Set([...a.keys(), ...b.keys()])]
    .filter((property) => a.get(property) !== b.get(property))
    .map((property) => ({ property, before: a.get(property) ?? null, after: b.get(property) ?? null }))
}

const nameOf = (rule) => rule.selectorText || rule.keyText || rule.cssText.split('{')[0].trim()

// The @media, @container and other blocks round a rule, outermost first.
function around(rule) {
  const out = []
  for (let r = rule.parentRule; r; r = r.parentRule) out.unshift(r.cssText.split('{')[0].trim())
  return out
}

// The file a stylesheet came from: Vite names it on the <style>, webpack in
// the source map at the end of it. Otherwise the stylesheet's own address.
export function fileOf(sheet) {
  const node = sheet.ownerNode
  const vite = node?.getAttribute?.('data-vite-dev-id')
  if (vite) return vite.split('?')[0]
  const map = !sheet.href && /sourceMappingURL=data:application\/json[^,]*;base64,([\w+/=]+)/.exec(node?.textContent || '')
  if (map) {
    try {
      const sources = JSON.parse(atob(map[1])).sources.filter((s) => !s.includes('node_modules'))
      if (sources.length === 1) return sources[0].replace(/^webpack:\/\/[^/]*\//, '').replace(/^\.\//, '')
    } catch {}
  }
  if (!sheet.href) return null
  try {
    return new URL(sheet.href).pathname
  } catch {
    return null
  }
}

export const count = (edits) => edits.reduce((n, e) => n + e.changes.length + (e.renamedFrom ? 1 : 0), 0)

const idOf = (edit) => JSON.stringify([edit.file, edit.within, edit.renamedFrom || edit.selector])

export function createStyleWatch({ sheets, storage, key = 'taglio:styles', onChange = () => {} }) {
  const seen = new WeakMap() // rule -> { selector, css }, as it was
  let live = new Map() // rule -> edit, on the page now
  let held = [] // edits whose rule has gone from the page
  let last = ''
  try {
    held = JSON.parse(storage.getItem(key)) || []
  } catch {}

  const edits = () => {
    const current = [...live.values()]
    const ids = new Map(current.map((e) => [idOf(e), e]))
    // The same rule edited before and after a reload is one edit.
    const older = held.flatMap((h) => {
      const now = ids.get(idOf(h))
      if (!now) return [h]
      const more = h.changes.filter((c) => !now.changes.some((d) => d.property === c.property))
      return more.length ? [{ ...h, changes: more }] : []
    })
    return [...older.map((e) => ({ ...e, onPage: false })), ...current.map((e) => ({ ...e, onPage: true }))]
  }

  const settle = () => {
    const list = edits()
    const text = JSON.stringify(list)
    if (text === last) return
    last = text
    try {
      if (list.length) storage.setItem(key, text)
      else storage.removeItem(key)
    } catch {}
    onChange(list)
  }

  function scan() {
    const next = new Map()
    const present = new Set()
    const byName = held.length || live.size ? new Map() : null
    const walk = (rules, sheet) => {
      for (const rule of rules) {
        if (rule.style) {
          const selector = nameOf(rule)
          const css = rule.style.cssText
          const was = seen.get(rule)
          present.add(rule)
          if (byName) byName.set(selector, [...(byName.get(selector) || []), rule])
          if (!was) seen.set(rule, { selector, css })
          else if (was.css !== css || was.selector !== selector) {
            next.set(rule, {
              selector,
              ...(was.selector !== selector && { renamedFrom: was.selector }),
              within: around(rule),
              file: fileOf(sheet),
              changes: compare(was.css, css)
            })
          }
        }
        if (rule.cssRules?.length) walk(rule.cssRules, sheet)
      }
    }
    for (const sheet of sheets()) {
      let rules
      try {
        rules = sheet.cssRules
      } catch {
        continue // from another site
      }
      walk(rules, sheet)
    }
    for (const [rule, edit] of live) {
      if (present.has(rule)) continue
      held = [...held.filter((h) => idOf(h) !== idOf(edit)), merge(held.find((h) => idOf(h) === idOf(edit)), edit)]
    }
    live = next
    if (held.length && byName) held = held.map((edit) => remaining(edit, byName)).filter(Boolean)
    settle()
  }

  // What's left of an edit once the page's code has some or all of it.
  function remaining(edit, byName) {
    const rules = (byName.get(edit.selector) || []).filter(
      (rule) => !live.has(rule) && JSON.stringify(around(rule)) === JSON.stringify(edit.within)
    )
    if (!rules.length) return edit
    const now = rules.map((rule) => declarations(rule.style.cssText))
    const changes = edit.changes.filter((c) => !now.some((d) => (d.get(c.property) ?? null) === c.after))
    if (!changes.length) return null
    const { renamedFrom, ...rest } = edit
    return { ...rest, changes }
  }

  const merge = (older, newer) =>
    older ? { ...newer, changes: [...older.changes.filter((c) => !newer.changes.some((d) => d.property === c.property)), ...newer.changes] } : newer

  // Takes edits off the list, once sent or dismissed. They stay on the page,
  // and only a further edit to the same rule lists it again.
  function clear(list = edits()) {
    const ids = new Set(list.map(idOf))
    for (const [rule, edit] of live) {
      if (!ids.has(idOf(edit))) continue
      seen.set(rule, { selector: nameOf(rule), css: rule.style.cssText })
      live.delete(rule)
    }
    held = held.filter((h) => !ids.has(idOf(h)))
    settle()
  }

  return { scan, edits, clear }
}
