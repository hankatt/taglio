import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compare, count, createStyleWatch, declarations, fileOf } from '../client/styles.js'

const rule = (selectorText, cssText, parentRule = null) => ({ selectorText, style: { cssText }, parentRule })
const memory = () => {
  const data = {}
  return { getItem: (k) => data[k] ?? null, setItem: (k, v) => (data[k] = v), removeItem: (k) => delete data[k] }
}
const watchOf = (page, storage = memory()) => createStyleWatch({ sheets: () => page.sheets, storage })
const sheet = (...cssRules) => ({ cssRules })

test('declarations keep semicolons and colons inside urls and quotes', () => {
  const d = declarations('background: url("data:image/png;base64,AA=="); --x: a(b;c); color: red !important;')
  assert.deepEqual([...d], [['background', 'url("data:image/png;base64,AA==")'], ['--x', 'a(b;c)'], ['color', 'red !important']])
})

test('compare lists changed, added and removed properties', () => {
  assert.deepEqual(compare('padding: 8px; gap: 3px;', 'padding: 12px; opacity: 0.9;'), [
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
  watch.scan()
  assert.deepEqual(watch.edits(), [])
  a.style.cssText = 'gap: 4px;'
  watch.scan()
  assert.deepEqual(watch.edits(), [{ selector: '.a', within: ['@media (max-width: 767px)'], file: null, changes: [{ property: 'gap', before: '1px', after: '4px' }], onPage: true }])
  a.style.cssText = 'gap: 1px;'
  watch.scan()
  assert.deepEqual(watch.edits(), [])
})

test('a changed selector is an edit', () => {
  const a = rule('.a', 'gap: 1px;')
  const watch = watchOf({ sheets: [sheet(a)] })
  watch.scan()
  a.selectorText = '.a, .b'
  watch.scan()
  assert.equal(watch.edits()[0].renamedFrom, '.a')
  assert.equal(count(watch.edits()), 1)
})

test('a stylesheet the dev server replaces is not an edit, and unsent edits outlive it', () => {
  const a = rule('.a', 'gap: 1px; padding: 2px;')
  const page = { sheets: [sheet(a)] }
  const watch = watchOf(page)
  watch.scan()
  a.style.cssText = 'gap: 4px; padding: 8px;'
  watch.scan()
  // Something else in the file was saved: both edits are still wanted.
  page.sheets = [sheet(rule('.a', 'gap: 1px; padding: 2px;'), rule('.new', 'color: red;'))]
  watch.scan()
  assert.equal(count(watch.edits()), 2)
  assert.equal(watch.edits()[0].onPage, false)
  // The code catches up with one of them, then the other.
  page.sheets = [sheet(rule('.a', 'gap: 4px; padding: 2px;'))]
  watch.scan()
  assert.deepEqual(watch.edits()[0].changes, [{ property: 'padding', before: '2px', after: '8px' }])
  page.sheets = [sheet(rule('.a', 'gap: 4px; padding: 8px;'))]
  watch.scan()
  assert.deepEqual(watch.edits(), [])
})

test('unsent edits survive a page reload, and join a new edit to the same rule', () => {
  const storage = memory()
  const a = rule('.a', 'gap: 1px; padding: 2px;')
  const first = watchOf({ sheets: [sheet(a)] }, storage)
  first.scan()
  a.style.cssText = 'gap: 4px; padding: 2px;'
  first.scan()
  const b = rule('.a', 'gap: 1px; padding: 2px;')
  const second = watchOf({ sheets: [sheet(b)] }, storage)
  second.scan()
  assert.equal(count(second.edits()), 1)
  b.style.cssText = 'gap: 6px; padding: 9px;'
  second.scan()
  assert.deepEqual(second.edits().flatMap((e) => e.changes.map((c) => `${c.property} ${c.after}`)), ['gap 6px', 'padding 9px'])
})

test('a sent edit leaves the list, and only a further edit is listed', () => {
  const a = rule('.a', 'gap: 1px;')
  const watch = watchOf({ sheets: [sheet(a)] })
  watch.scan()
  a.style.cssText = 'gap: 4px;'
  watch.scan()
  watch.clear()
  watch.scan()
  assert.deepEqual(watch.edits(), [])
  a.style.cssText = 'gap: 5px;'
  watch.scan()
  assert.deepEqual(watch.edits()[0].changes, [{ property: 'gap', before: '4px', after: '5px' }])
})

test('a stylesheet from another site is skipped', () => {
  const blocked = { get cssRules() { throw new Error('SecurityError') } }
  const a = rule('.a', 'gap: 1px;')
  const watch = watchOf({ sheets: [blocked, sheet(a)] })
  watch.scan()
  a.style.cssText = 'gap: 2px;'
  watch.scan()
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
