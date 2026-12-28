import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compare, count, createStyleWatch, declarations, fileOf, snapshot } from '../client/styles.js'

// A declaration block like the browser's. `each` is what it splits the text
// into, when that isn't the text's own properties.
const block = (cssText, each) => {
  const style = { cssText, each }
  const map = () => new Map(style.each || [...declarations(style.cssText)])
  return new Proxy(style, {
    get(_, name) {
      if (name === 'length') return map().size
      if (/^\d+$/.test(String(name))) return [...map().keys()][name]
      if (name === 'getPropertyValue') return (p) => (map().get(p) ?? '').replace(/ !important$/, '')
      if (name === 'getPropertyPriority') return (p) => (/ !important$/.test(map().get(p)) ? 'important' : '')
      return style[name]
    }
  })
}
const rule = (selectorText, cssText, parentRule = null) => ({ selectorText, style: block(cssText), parentRule })
const diff = (a, b, parts) => compare(snapshot(a), snapshot(b), parts)
const memory = () => {
  const data = {}
  return { getItem: (k) => data[k] ?? null, setItem: (k, v) => (data[k] = v), removeItem: (k) => delete data[k] }
}
const watchOf = (page, storage = memory(), more = {}) => createStyleWatch({ sheets: () => page.sheets, storage, ...more })
const sheet = (...cssRules) => ({ cssRules })

test('declarations keep semicolons and colons inside urls and quotes', () => {
  const d = declarations('background: url("data:image/png;base64,AA=="); --x: a(b;c); color: red !important;')
  assert.deepEqual([...d], [['background', 'url("data:image/png;base64,AA==")'], ['--x', 'a(b;c)'], ['color', 'red !important']])
})

test('compare lists changed, added and removed properties', () => {
  assert.deepEqual(diff(block('padding: 8px; gap: 3px;'), block('padding: 12px; opacity: 0.9;')), [
    { property: 'padding', before: '8px', after: '12px' },
    { property: 'gap', before: '3px', after: null },
    { property: 'opacity', before: null, after: '0.9' }
  ])
})

test('an edit is found, with the block it is in, and goes when it is undone', () => {
  const media = { cssText: '@media (max-width: 767px) { .a { gap: 1px } }', parentRule: null }
  const a = rule('.a', 'gap: 1px;', media)
  media.cssRules = [a]
  const watch = watchOf({ sheets: [sheet(media)] })
  watch.scan(true)
  assert.deepEqual(watch.edits(), [])
  a.style.cssText = 'gap: 4px;'
  watch.scan(true)
  assert.deepEqual(watch.edits(), [{ selector: '.a', within: ['@media (max-width: 767px)'], file: null, changes: [{ property: 'gap', before: '1px', after: '4px' }], onPage: true }])
  a.style.cssText = 'gap: 1px;'
  watch.scan(true)
  assert.deepEqual(watch.edits(), [])
})

test('a changed selector is an edit', () => {
  const a = rule('.a', 'gap: 1px;')
  const watch = watchOf({ sheets: [sheet(a)] })
  watch.scan(true)
  a.selectorText = '.a, .b'
  watch.scan(true)
  assert.equal(watch.edits()[0].renamedFrom, '.a')
  assert.equal(count(watch.edits()), 1)
})

test('a stylesheet the dev server replaces is not an edit, and unsent edits outlive it', () => {
  const a = rule('.a', 'gap: 1px; padding: 2px;')
  const page = { sheets: [sheet(a)] }
  const watch = watchOf(page)
  watch.scan(true)
  a.style.cssText = 'gap: 4px; padding: 8px;'
  watch.scan(true)
  // Something else in the file was saved: both edits are still wanted.
  page.sheets = [sheet(rule('.a', 'gap: 1px; padding: 2px;'), rule('.new', 'color: red;'))]
  watch.scan(true)
  assert.equal(count(watch.edits()), 2)
  assert.equal(watch.edits()[0].onPage, false)
  // The code catches up with one of them, then the other.
  page.sheets = [sheet(rule('.a', 'gap: 4px; padding: 2px;'))]
  watch.scan(true)
  assert.deepEqual(watch.edits()[0].changes, [{ property: 'padding', before: '2px', after: '8px' }])
  page.sheets = [sheet(rule('.a', 'gap: 4px; padding: 8px;'))]
  watch.scan(true)
  assert.deepEqual(watch.edits(), [])
})

test('unsent edits survive a page reload, and join a new edit to the same rule', () => {
  const storage = memory()
  const a = rule('.a', 'gap: 1px; padding: 2px;')
  const first = watchOf({ sheets: [sheet(a)] }, storage)
  first.scan(true)
  a.style.cssText = 'gap: 4px; padding: 2px;'
  first.scan(true)
  const b = rule('.a', 'gap: 1px; padding: 2px;')
  const second = watchOf({ sheets: [sheet(b)] }, storage)
  second.scan(true)
  assert.equal(count(second.edits()), 1)
  b.style.cssText = 'gap: 6px; padding: 9px;'
  second.scan(true)
  assert.deepEqual(second.edits().flatMap((e) => e.changes.map((c) => `${c.property} ${c.after}`)), ['gap 6px', 'padding 9px'])
})

test('a sent edit leaves the list, and only a further edit is listed', () => {
  const a = rule('.a', 'gap: 1px;')
  const watch = watchOf({ sheets: [sheet(a)] })
  watch.scan(true)
  a.style.cssText = 'gap: 4px;'
  watch.scan(true)
  watch.clear()
  watch.scan(true)
  assert.deepEqual(watch.edits(), [])
  a.style.cssText = 'gap: 5px;'
  watch.scan(true)
  assert.deepEqual(watch.edits()[0].changes, [{ property: 'gap', before: '4px', after: '5px' }])
})

test('a stylesheet from another site is skipped', () => {
  const blocked = { get cssRules() { throw new Error('SecurityError') } }
  const a = rule('.a', 'gap: 1px;')
  const watch = watchOf({ sheets: [blocked, sheet(a)] })
  watch.scan(true)
  a.style.cssText = 'gap: 2px;'
  watch.scan(true)
  assert.equal(watch.edits().length, 1)
})

test('the file comes from Vite, a webpack source map or the address', () => {
  const style = (attr, textContent = '') => ({ ownerNode: { getAttribute: () => attr, textContent }, href: null })
  const map = (sources) => `.a{}\n/*# sourceMappingURL=data:application/json;charset=utf-8;base64,${btoa(JSON.stringify({ sources }))} */`
  assert.equal(fileOf(style('/p/src/a.css')), '/p/src/a.css')
  assert.equal(fileOf(style(null, map(['webpack://./src/a.css']))), 'src/a.css')
  assert.equal(fileOf(style(null, map(['webpack://shop/./src/a.css']))), 'src/a.css')
  assert.equal(fileOf({ ownerNode: null, href: 'http://localhost:3000/a.css?v=1' }), '/a.css')
  assert.equal(fileOf(style(null)), null)
})

const sides = ['top', 'right', 'bottom', 'left']
const parts = (property) => (/^(padding|border-color)$/.test(property) ? sides.map((s) => property.replace(/^(padding|border)/, `$1-${s}`)) : property === 'border' ? sides.map((s) => `border-${s}-color`) : [property])

test('a property added beside its shorthand is one change', () => {
  const border = (top) => sides.map((s) => [`border-${s}-color`, s === 'top' ? top : 'red'])
  assert.deepEqual(
    diff(block('border: 1px solid red;', border('red')), block('border-width: 1px; border-color: blue red red;', [...border('blue')]), parts)
      .filter((c) => c.property !== 'border-width'),
    [{ property: 'border-top-color', before: 'red', after: 'blue' }]
  )
  const pending = sides.map((s) => [`padding-${s}`, ''])
  const mixed = sides.map((s) => [`padding-${s}`, s === 'top' ? '4px' : ''])
  const plain = block('padding: var(--pad);', pending)
  const added = block('padding-top: 4px; padding-right: ; padding-bottom: ; padding-left: ;', mixed)
  assert.deepEqual(diff(plain, added, parts), [{ property: 'padding-top', before: null, after: '4px' }])
  assert.deepEqual(diff(added, plain, parts), [{ property: 'padding-top', before: '4px', after: null }])
})

test('a whole shorthand is one change', () => {
  const pad = (v) => block(`padding: ${v};`, sides.map((s) => [`padding-${s}`, v]))
  assert.deepEqual(diff(pad('8px'), pad('12px'), parts), [{ property: 'padding', before: '8px', after: '12px' }])
  assert.deepEqual(diff(pad('8px'), block(''), parts), [{ property: 'padding', before: '8px', after: null }])
  assert.deepEqual(diff(block(''), pad('8px'), parts), [{ property: 'padding', before: null, after: '8px' }])
})

test('a value on its way is listed once, when it settles', () => {
  const a = rule('.a', 'gap: 1px;')
  const calls = []
  const watch = watchOf({ sheets: [sheet(a)] }, memory(), { onChange: (edits) => calls.push(edits[0]?.changes[0].after) })
  watch.scan()
  for (const v of [2, 3, 4]) {
    a.style.cssText = `gap: ${v}px;`
    watch.scan()
  }
  assert.deepEqual(calls, [])
  watch.scan()
  watch.scan()
  assert.deepEqual(calls, ['4px'])
})

test('an edit undone by a reload is only listed on its own page', () => {
  const storage = memory()
  const a = rule('.a', 'gap: 1px;')
  const first = watchOf({ sheets: [sheet(a)] }, storage, { path: () => '/one' })
  first.scan(true)
  a.style.cssText = 'gap: 4px;'
  first.scan(true)
  const at = (path) => {
    const watch = watchOf({ sheets: [sheet(rule('.a', 'gap: 1px;'))] }, storage, { path: () => path })
    watch.scan(true)
    return count(watch.edits())
  }
  assert.deepEqual([at('/two'), at('/one')], [0, 1])
})

test('an edit goes when the code reaches the value another way', () => {
  const a = rule('.a', 'gap: 1px;')
  const page = { sheets: [sheet(a)] }
  const watch = watchOf(page, memory(), { computed: () => '4px' })
  watch.scan(true)
  a.style.cssText = 'gap: 4px;'
  watch.scan(true)
  page.sheets = [sheet(rule('.a', 'gap: 1px;'))]
  watch.scan(true)
  assert.equal(count(watch.edits()), 1)
  page.sheets = [sheet(rule('.a', 'gap: var(--gap);'))]
  watch.scan(true)
  assert.equal(count(watch.edits()), 0)
})

test('edits that could not be sent come back, with any made since', () => {
  const a = rule('.a', 'gap: 1px;')
  const watch = watchOf({ sheets: [sheet(a)] })
  watch.scan(true)
  a.style.cssText = 'gap: 4px;'
  watch.scan(true)
  const back = watch.clear()
  assert.equal(count(watch.edits()), 0)
  a.style.cssText = 'gap: 4px; color: red;'
  back()
  assert.deepEqual(watch.edits()[0].changes, [
    { property: 'gap', before: '1px', after: '4px' },
    { property: 'color', before: null, after: 'red' }
  ])
})

test('sent edits can be listed again after a reload, with any made since', () => {
  const list = [{ selector: '.a', within: [], file: null, changes: [{ property: 'gap', before: '1px', after: '4px' }], onPage: true }]
  const a = rule('.a', 'gap: 1px; color: blue;')
  const watch = watchOf({ sheets: [sheet(a)] }, memory(), { path: () => '/' })
  watch.scan(true)
  watch.restore(list, '/')
  assert.deepEqual(watch.edits().map((e) => [e.changes, e.onPage]), [[list[0].changes, false]])
  a.style.cssText = 'gap: 1px; color: red;'
  watch.scan(true)
  assert.equal(count(watch.edits()), 2)
})
