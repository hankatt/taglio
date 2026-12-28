import assert from 'node:assert/strict'
import { browserTest, until, wait } from './chrome.js'

browserTest('a reload while annotations are sent neither loses nor repeats one', async (p) => {
  let expected = []
  // At moments when a save may be under way.
  for (const [i, ms] of [0, 3, 8, 20].entries()) {
    const batch = ['A', 'B', 'C'].map((letter) => letter + i)
    await p.annotate(batch.slice(0, 2))
    await p.slice('#buy')
    await p.type(batch[2])
    await p.key('Enter', { command: true, now: true })
    await wait(ms)
    await p.reload()
    expected = [...expected, ...batch]
    assert.ok(await until(() => p.notes().length >= expected.length), `after ${ms} ms, arrived: ${p.texts()}`)
    assert.deepEqual(p.texts(), expected)
    assert.deepEqual(p.notes().slice(-3).map((n) => n.annotation), [1, 2, 3].map((number) => ({ number, of: 3 })))
    assert.deepEqual(await p.marks(), [])
  }
  assert.ok(await until(async () => (await p.bars()).every((bar) => bar.text === 'Sent 3 annotations')))
})

browserTest('a reload in the middle of an upload does not repeat a note', async (p) => {
  await p.annotate(['One', 'Two', 'Three'])
  await wait(800)
  await p.slowUpload(true)
  await p.button('Send all')
  assert.ok(await until(() => p.notes().length >= 1, 15))
  await wait(150)
  await p.slowUpload(false)
  await p.reload()
  assert.ok(await until(async () => (await p.bars())[0]?.text === 'Sent 3 annotations'))
  assert.deepEqual(p.texts(), ['One', 'Two', 'Three'])
})

browserTest('an annotation survives a reload right after Add, and follows its list again', async (p) => {
  await p.pencil()
  await p.slice('#two')
  await p.type('Quick')
  const add = await p.find('Add')
  await p.press(add.x, add.y)
  await p.reload()
  const [before] = await p.marks()
  assert.equal(before?.note, 'Quick')
  await p.run(`document.getElementById('list').scrollTop = 30`)
  await wait(200)
  assert.equal((await p.marks())[0].y, before.y - 30)
})

browserTest('style changes cancelled after a reload are listed again', async (p) => {
  const listed = () => p.run(`[...document.querySelectorAll('button[data-taglio]')].some((b) => !b.closest('[inert]') && b.textContent === 'Style change')`)
  await wait(800)
  await p.run(`[...document.styleSheets[0].cssRules].find((r) => r.selectorText === '#buy').style.background = 'red'`)
  assert.ok(await until(listed))
  await p.button('Send')
  assert.ok(await until(() => p.notes().length === 1))
  await wait(400)
  await p.reload()
  assert.equal(await listed(), false)
  await p.button('Cancel this note')
  assert.ok(await until(listed))
})
