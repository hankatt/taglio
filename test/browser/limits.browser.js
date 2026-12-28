import assert from 'node:assert/strict'
import { browserTest, until } from './chrome.js'

const sendOne = async (p, note) => {
  await p.pencil()
  await p.slice('#buy')
  await p.type(note)
  await p.button('Send')
}

browserTest('notes go when localStorage is full', async (p) => {
  await p.run(`(() => { for (let size = 4e6; size >= 1; size = Math.floor(size / 2)) try { for (let i = 0; ; i++) localStorage.setItem('fill' + size + '-' + i, 'x'.repeat(size)) } catch {} })()`)
  await sendOne(p, 'Full')
  assert.ok(await until(() => p.texts().includes('Full')))
  await p.annotate(['One', 'Two'])
  await p.button('Send all')
  assert.ok(await until(() => p.notes().length === 3))
})

browserTest('a note with pictures too large to send goes without them', async (p) => {
  // Spaces at the end don't change the picture.
  await p.run(`(() => { const real = HTMLCanvasElement.prototype.toDataURL; HTMLCanvasElement.prototype.toDataURL = function (...args) { return real.apply(this, args) + ' '.repeat(45e6) } })()`)
  await sendOne(p, 'Large')
  assert.ok(await until(() => p.notes().length === 1, 15))
  const note = p.record(p.notes()[0])
  assert.deepEqual([note.image, note.screenshot], [null, null])
  assert.match(note.captureError, /too large/)
})
