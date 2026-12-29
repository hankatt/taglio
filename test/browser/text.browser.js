import assert from 'node:assert/strict'
import { browserTest, until, wait } from './chrome.js'

const all = (p) => p.run(`(() => { const r = document.createRange(); r.selectNodeContents(document.activeElement); getSelection().removeAllRanges(); getSelection().addRange(r) })()`)
const text = (p, selector) => p.run(`document.querySelector('${selector}').textContent`)
const typeOver = async (p, selector, words) => {
  await p.clickOn(selector)
  await all(p)
  await p.type(words)
  await wait(100) // the tick follows the text's size
}

browserTest('text typed on the page becomes an annotation with the old and new text', async (p) => {
  await p.run(`(() => {
    const h1 = document.querySelector('h1')
    h1.innerHTML = 'I led <b>design</b> of a<br>service'
    window.kept = [...h1.childNodes, h1.querySelector('b').firstChild]
    window.heard = []
    for (const type of ['keydown', 'keyup', 'click', 'input']) document.addEventListener(type, (e) => e.target.closest('[data-taglio]') || heard.push(type))
  })()`)
  await p.pencil()
  await typeOver(p, 'h1', 'We built it')
  assert.deepEqual(await p.run('heard'), [], 'the page hears none of the typing')
  await p.find('Discard this change')
  await p.button('Add this change')
  assert.equal(await text(p, 'h1'), 'We built it')
  assert.deepEqual(await p.run(`(() => { const h1 = document.querySelector('h1'); return [kept.map((n) => h1.contains(n)), h1.getAttributeNames(), h1.getAttribute('style')] })()`), [[true, true, true, true, true, true], [], null], 'the same nodes, and nothing left behind')
  assert.deepEqual((await p.marks()).map((m) => [m.number, m.note]), [['1', 'Change the text "I led design of a\nservice" to "We built it"']])

  // A button, where the space bar is a press.
  await p.run(`document.querySelector('#buy').onclick = () => heard.push('bought')`)
  await p.clickOn('#buy')
  await all(p)
  await p.type('Buy')
  await p.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' })
  await p.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 })
  await p.type('now')
  await p.key('Enter')
  assert.equal(await text(p, '#buy'), 'Buy now')
  assert.deepEqual(await p.run('heard'), [])

  await typeOver(p, '#edge', 'Side')
  await p.key('Escape')
  assert.deepEqual(await p.run('heard'), [], 'nor Esc, which would close a dialog')

  // Changing it again keeps its number, and starts from what's in the code.
  await typeOver(p, 'h1', 'We made it')
  await p.key('Enter')
  assert.deepEqual((await p.marks()).map((m) => m.note).sort(), ['Change the text "Buy" to "Buy now"', 'Change the text "I led design of a\nservice" to "We made it"'].sort())
  assert.equal((await p.marks())[0].number, '1')

  await p.button('Send all')
  assert.ok(await until(() => p.notes().length === 2))
  const [first, second] = p.notes()
  assert.equal(first.textChange, true)
  const saved = p.record(first)
  assert.deepEqual(saved.textChange, { before: 'I led design of a\nservice', after: 'We made it' })
  assert.match(saved.elements.map((e) => e.text).join('|'), /I led/, 'the elements have the text in the code')
  assert.ok(saved.image && !saved.captureError)
  assert.equal(await text(p, '#buy'), 'Buy now', 'it stays once sent')
  p.status(second.id, 'failed', 'No')
  assert.ok(await until(async () => (await text(p, '#buy')) === 'Buy'), 'a failed one brings the old text back')
  assert.equal(await text(p, 'h1'), 'We made it')
})

browserTest('the cross, Esc and Remove put the old text back, and a reload keeps the change', async (p) => {
  await p.run(`dispatchEvent(new KeyboardEvent('keydown', { altKey: true, shiftKey: true, code: 'KeyS' }))`)
  await typeOver(p, '#buy', 'Get')
  await p.click(900, 600)
  assert.equal(await text(p, '#buy'), 'Get', 'a click beside it keeps what was typed')
  await p.button('Discard this change')
  assert.equal(await text(p, '#buy'), 'Buy')
  await typeOver(p, '#buy', 'Get')
  await p.key('Escape')
  assert.equal(await text(p, '#buy'), 'Buy')
  await p.clickOn('#buy')
  await p.key('Enter')
  assert.deepEqual(await p.marks(), [], 'the same text adds nothing')

  await typeOver(p, '#edge', 'Side')
  await p.key('Enter')
  const [mark] = await p.marks()
  assert.ok(await p.run('document.documentElement.scrollWidth <= innerWidth'))
  await p.key('Escape')
  await wait(300)
  assert.ok(!(await p.slicing()), 'Esc turns the pencil off')
  await p.reload()
  assert.ok(await until(async () => (await text(p, '#edge')) === 'Side'), 'the change is back after a reload')
  await p.click(mark.tagX + 4, mark.tagY + 12)
  await p.button('Remove')
  assert.equal(await text(p, '#edge'), 'Edge')
  await p.button('Undo')
  assert.equal(await text(p, '#edge'), 'Side')
  await p.button('Clear')
  assert.equal(await text(p, '#edge'), 'Edge')
})

browserTest('a drag over text slices, a click on it types, and the pointer says which', async (p) => {
  const cursor = () => p.run(`[...document.querySelectorAll('div[data-taglio]')].find((el) => el.style.inset === '0px').style.cursor`)
  await p.run(`document.body.insertAdjacentHTML('beforeend', '<div id="picture" style="position:absolute;left:600px;top:300px;width:200px;height:120px;background:#648"></div>')`)
  const pressed = () => p.run(`document.querySelector('button[data-taglio][aria-pressed]').getAttribute('aria-pressed')`)
  assert.equal(await pressed(), 'false')
  await p.pencil()
  assert.equal(await pressed(), 'true')
  await p.pencil()
  assert.equal(await pressed(), 'false')
  await p.pencil()
  await p.mouse('mouseMoved', 120, 100)
  assert.equal(await cursor(), 'text')
  await p.mouse('mouseMoved', 700, 350)
  assert.equal(await cursor(), 'crosshair')

  await p.slice('h1')
  await p.find('Send')
  await p.key('Escape')
  await p.pencil()
  await p.clickOn('#picture')
  await p.type('Brighter')
  await p.button('Add')
  assert.deepEqual((await p.marks()).map((m) => [m.x, m.y, m.width, m.height]), [[600, 300, 200, 120]], 'a click without text takes the element')

  // From one text straight to another, and a press beside it only ends it.
  await p.clickOn('h1')
  await p.clickOn('#two')
  assert.equal(await p.run('document.activeElement.id'), 'two')
  await p.click(700, 600)
  assert.equal(await p.run(`document.querySelectorAll('textarea[data-taglio]').length`), 0)
  assert.ok(await p.slicing())
  await typeOver(p, '#two', 'Second')
  await p.key('Enter', { command: true })
  assert.ok(await until(() => p.notes().length === 2))
  assert.deepEqual(p.record(p.notes()[1]).textChange, { before: 'Two', after: 'Second' })
})
