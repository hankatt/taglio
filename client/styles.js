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

// A declaration block as it is now: its text, and each single property the
// browser holds for it, so `padding: 8px` is also padding-top and the rest.
export function snapshot(style) {
  const each = new Map()
  for (let i = 0; i < style.length; i++) {
    const name = style[i]
    const value = style.getPropertyValue(name)
    each.set(name, value && style.getPropertyPriority(name) ? `${value} !important` : value)
  }
  return { css: style.cssText, each }
}

// What differs between two snapshots. `before` is null for a property that
// was added, `after` for one that was removed or unticked.
//
// The text alone would mislead: with border-top-color added next to border,
// the browser writes border as border-width, border-style and so on. So a
// property counts as written only when it's in both texts, or when none of
// its parts are left or were there before. The rest is compared part by part.
// A part is empty when its shorthand has a variable, which is no value of its
// own. `parts` names the single properties a declaration sets.
export function compare(before, after, parts = (property) => [property]) {
  const a = declarations(before.css)
  const b = declarations(after.css)
  const out = []
  const covered = new Set()
  const add = (property, was, now) => {
    if ((was || null) !== (now || null)) out.push({ property, before: was || null, after: now || null })
  }
  for (const property of new Set([...a.keys(), ...b.keys()])) {
    const was = a.get(property)
    const now = b.get(property)
    if (was === now) continue
    const own = parts(property, now || was)
    const names = own.length ? own : [property]
    const whole =
      was === undefined ? !names.some((n) => before.each.has(n)) : now === undefined ? !names.some((n) => after.each.has(n)) : true
    if (!whole) continue
    add(property, was, now)
    for (const n of names) covered.add(n)
  }
  for (const name of new Set([...before.each.keys(), ...after.each.keys()])) {
    if (!covered.has(name)) add(name, before.each.get(name), after.each.get(name))
  }
  return out
}

const valueIn = ({ css, each }, property) => declarations(css).get(property) || each.get(property) || null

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

// `path` is the page's address, `parts` is for compare, and `computed` gives
// the value a property ends up with on an element the selector matches.
export function createStyleWatch({
  sheets,
  storage,
  key = 'taglio:styles',
  path = () => '',
  parts,
  computed = () => null,
  onChange = () => {}
}) {
  const seen = new WeakMap() // rule -> { selector, ...snapshot }, as it was
  let live = new Map() // rule -> edit, on the page now
  let held = [] // edits whose rule has gone from the page
  let stored = ''
  try {
    held = JSON.parse(storage.getItem(key)) || []
  } catch {}

  const all = () => {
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

  // An edit that a reload has undone is only listed on the page it was made
  // on. The others wait in storage.
  const here = (list) =>
    list.filter((e) => e.onPage || e.path === undefined || e.path === path()).map(({ path: _, ...e }) => e)

  let shown = here(all())
  let last = JSON.stringify(shown)
  let next = last

  // Lists the edits once they've been the same for two scans, so a value being
  // typed or stepped is one change, not one for each value on the way. `now`
  // lists them at once.
  const settle = (now) => {
    const list = all()
    const text = JSON.stringify(list)
    if (text !== stored) {
      stored = text
      try {
        if (list.length) storage.setItem(key, text)
        else storage.removeItem(key)
      } catch {}
    }
    const visible = here(list)
    const was = next
    next = JSON.stringify(visible)
    if (next === last || (!now && next !== was)) return
    last = next
    shown = visible
    onChange(shown)
  }

  function scan(now = false) {
    const found = new Map()
    const present = new Set()
    const byName = held.length || live.size ? new Map() : null
    const walk = (rules, sheet) => {
      for (const rule of rules) {
        if (rule.style) {
          const selector = nameOf(rule)
          const was = seen.get(rule)
          present.add(rule)
          if (byName) byName.set(selector, [...(byName.get(selector) || []), rule])
          if (!was) seen.set(rule, { selector, ...snapshot(rule.style) })
          else if (was.css !== rule.style.cssText || was.selector !== selector) {
            const changes = compare(was, snapshot(rule.style), parts)
            const renamed = was.selector !== selector
            if (changes.length || renamed) {
              const known = live.get(rule)
              const same = known && known.selector === selector && JSON.stringify(known.changes) === JSON.stringify(changes)
              found.set(rule, {
                selector,
                ...(renamed && { renamedFrom: was.selector }),
                within: around(rule),
                file: fileOf(sheet),
                changes,
                path: same ? known.path : path()
              })
            }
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
    live = found
    if (held.length && byName) held = held.map((edit) => remaining(edit, byName)).filter(Boolean)
    settle(now)
  }

  // What's left of an edit once the page's code has some or all of it. The
  // code may get there another way, as with a variable: then the rule no
  // longer has the old value, and the element has the new one.
  function remaining(edit, byName) {
    const rules = (byName.get(edit.selector) || []).filter(
      (rule) => !live.has(rule) && JSON.stringify(around(rule)) === JSON.stringify(edit.within)
    )
    if (!rules.length) return edit
    const now = rules.map((rule) => snapshot(rule.style))
    const done = (c) =>
      now.some((n) => {
        const value = valueIn(n, c.property)
        return value === c.after || (value !== c.before && c.after !== null && computed(edit.selector, c.property) === c.after)
      })
    const changes = edit.changes.filter((c) => !done(c))
    if (!changes.length) return null
    const { renamedFrom, ...rest } = edit
    return { ...rest, changes }
  }

  const merge = (older, newer) =>
    older ? { ...newer, changes: [...older.changes.filter((c) => !newer.changes.some((d) => d.property === c.property)), ...newer.changes] } : newer

  // Takes edits off the list, once sent or dismissed. They stay on the page,
  // and only a further edit to the same rule lists it again. Returns a
  // function that puts them back, for a note that couldn't be sent.
  function clear(list = shown) {
    const ids = new Set(list.map(idOf))
    const rules = []
    for (const [rule, edit] of live) {
      if (!ids.has(idOf(edit))) continue
      rules.push([rule, edit, seen.get(rule)])
      seen.set(rule, { selector: nameOf(rule), ...snapshot(rule.style) })
      live.delete(rule)
    }
    const gone = held.filter((h) => ids.has(idOf(h)))
    held = held.filter((h) => !ids.has(idOf(h)))
    settle(true)
    return () => {
      for (const [rule, edit, was] of rules) {
        seen.set(rule, was)
        live.set(rule, edit)
      }
      held = [...held, ...gone]
      scan(true)
    }
  }

  // Lists edits that were sent from `path` again, after a reload has thrown
  // away what clear returned.
  function restore(list, path) {
    for (const { onPage, ...edit } of list) {
      const known = held.find((h) => idOf(h) === idOf(edit))
      held = [...held.filter((h) => h !== known), known ? merge({ ...edit, path }, known) : { ...edit, path }]
    }
    scan(true)
  }

  return { scan, edits: () => shown, clear, restore }
}
