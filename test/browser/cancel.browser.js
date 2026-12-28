import assert from 'node:assert/strict'
import fs from 'node:fs'
import { browserTest, until, wait } from './chrome.js'

browserTest('one cancelled as it is sent is called off', async (p) => {
  await p.annotate(['One', 'Two', 'Three'])
  await p.button('Send all')
  const [bar] = await p.bars()
  await p.click(bar.x, bar.y)
  await p.button('Cancel annotation 3')
  assert.ok(await until(async () => (await p.bars())[0]?.text === 'Sent 2 annotations'))
  await wait(500)
  const off = p.lines.filter((l) => l.cancelled).map((l) => l.note)
  assert.deepEqual(p.texts().filter((note) => !off.includes(note)), ['One', 'Two'])
})

browserTest('a single note can be cancelled, and a failed cancel says why', async (p) => {
  const send = async (note) => {
    await p.pencil()
    await p.slice('#buy')
    await p.type(note)
    await p.button('Send')
    assert.ok(await until(() => p.texts().includes(note)))
    await wait(400)
  }
  const { shown } = p
  await send('Solo')
  await p.button('Cancel this note')
  assert.ok(await until(() => p.lines.some((l) => l.cancelled)))
  assert.ok(await until(() => shown('Cancelled')))
  assert.ok(await until(async () => !(await shown('Solo'))), 'it goes after a moment')

  await send('Gone')
  fs.unlinkSync(p.notes().at(-1).json)
  await p.button('Cancel this note')
  assert.ok(await until(() => shown('Cancelled')), 'one whose file was deleted counts as cancelled')
  await until(async () => !(await shown('Gone')))

  await send('Kept')
  await p.stopWatch()
  await p.button('Cancel this note')
  assert.ok(await until(() => shown("Couldn't cancel, no terminal connected")))
  assert.ok(await until(() => shown('Kept')), 'the note returns')
})
