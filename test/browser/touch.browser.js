import assert from 'node:assert/strict'
import { browserTest, until, wait } from './chrome.js'

browserTest('a finger can tap text to type on it, or drag round something', async (p) => {
  await p.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 750, deviceScaleFactor: 2, mobile: true })
  await p.send('Emulation.setTouchEmulationEnabled', { enabled: true })
  await p.reload()
  const touch = (type, x, y) => p.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] })
  const tap = async (x, y) => {
    await touch('touchStart', x, y)
    await touch('touchEnd')
    await wait(500)
  }
  const send = async (note) => {
    await p.type(note)
    const { x, y } = await p.find('Send')
    await tap(x, y)
    assert.ok(await until(() => p.texts().includes(note)), `${note} arrives`)
    return p.record(p.notes().at(-1))
  }
  const pencil = async () => {
    const all = await p.buttons()
    const { x, y } = all.find((b) => b.label?.startsWith('taglio'))
    await tap(x, y)
  }
  const buy = await p.run(`(() => { const r = document.querySelector('#buy').getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } })()`)

  await pencil()
  await tap(buy.x + 20, buy.y + 20)
  await p.type('Now ')
  await wait(100) // the tick follows the text's size
  const keep = await p.find('Add this change')
  await tap(keep.x, keep.y)
  const [mark] = await p.marks()
  assert.match(mark.note, /^Change the text "Buy" to ".*Now/)
  const clear = await p.find('Clear')
  await tap(clear.x, clear.y)
  await p.key('Escape')

  const before = await p.run('scrollY')
  await pencil()
  await touch('touchStart', 60, 400)
  for (let i = 1; i <= 12; i++) {
    await touch('touchMove', 60 + i * 15, 400 - i * 15)
    await wait(16)
  }
  await touch('touchEnd')
  await wait(500)
  const dragged = await send('Dragged')
  assert.ok(Math.abs(dragged.rect.width - 180) < 3 && Math.abs(dragged.rect.height - 180) < 3, JSON.stringify(dragged.rect))
  assert.equal(await p.run('scrollY'), before, 'the page does not scroll')
})
