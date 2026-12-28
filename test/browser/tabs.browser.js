import assert from 'node:assert/strict'
import { browserTest, until, wait } from './chrome.js'

const numbers = (tab) => tab.run(`document.querySelectorAll('[aria-label^="Edit annotation"]').length`)

browserTest('a second tab leaves the notes being sent alone', async (p) => {
  await p.annotate(['One', 'Two', 'Three'])
  await wait(800)
  await p.slowUpload(true)
  await p.button('Send all')
  await wait(300)
  const second = await p.openTab()
  await p.slowUpload(false)
  assert.ok(await until(async () => (await p.bars())[0]?.text === 'Sent 3 annotations', 20))
  assert.deepEqual(p.texts(), ['One', 'Two', 'Three'])
  await second.close()
})

browserTest('a duplicated tab does not take the annotations, but a new one gets those of a closed tab', async (p) => {
  await p.annotate(['One', 'Two'])
  await p.key('Escape')
  const name = await p.run(`sessionStorage.getItem('taglio:tab')`)
  const copy = await p.openTab(`sessionStorage.getItem('taglio:tab') || sessionStorage.setItem('taglio:tab', '${name}')`)
  await wait(4500)
  assert.equal(await numbers(copy), 0)
  assert.notEqual(await copy.run(`sessionStorage.getItem('taglio:tab')`), name)

  await p.go('about:blank')
  await copy.go(p.url)
  assert.ok(await until(async () => (await numbers(copy)) === 2, 10), 'adopted')
  await copy.close()
})

browserTest('a tab writes the list only when it changes', async (p) => {
  await p.annotate(['One', 'Two'])
  await p.button('Send all')
  assert.ok(await until(() => p.notes().length === 2))
  p.status(p.notes()[0].id, 'done')
  assert.ok(await until(async () => (await p.bars())[0].text === 'Done 1 of 2'))
  await p.run(`window.writes = 0; const set = Storage.prototype.setItem; Storage.prototype.setItem = function (key, value) { if (key === '${p.storage}') window.writes++; return set.call(this, key, value) }; 0`)
  await wait(3500)
  assert.equal(await p.run('window.writes'), 0)
})
