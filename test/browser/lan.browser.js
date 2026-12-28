import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { lanAddresses } from '../../lib/lan.js'
import { browserTest, until, wait } from './chrome.js'

const host = lanAddresses()[0]?.address
const CLI = path.join(import.meta.dirname, '../../bin/taglio.js')

browserTest('over the Wi-Fi a page pairs with a code, sends what waited, and can be removed', async (p) => {
  const { shown } = p
  const codes = () => p.lines.filter((l) => l.pairing).map((l) => l.pairing.code)
  const typeCode = async (code) => {
    await p.type(code)
    await wait(400)
  }
  assert.ok(await until(() => p.lines.some((l) => l.lan?.includes(host))))
  assert.ok(await until(() => shown("This device isn't paired")))
  await p.pencil()
  await p.slice('#buy')
  await p.type('Waited')
  await p.button('Send')
  await wait(1000)
  assert.deepEqual(p.texts(), [])
  assert.deepEqual(codes(), [], 'no code until someone asks')

  await p.button('Pair')
  assert.ok(await until(() => codes().length === 1))
  await typeCode(codes()[0] === '000000' ? '000001' : '000000')
  assert.ok(await until(() => shown('Wrong code')))
  await typeCode(codes()[0])
  assert.ok(await until(() => p.texts().includes('Waited')), 'the waiting note goes')
  assert.equal(p.record(p.notes()[0]).origin, new URL(p.url).origin)
  assert.ok(await until(async () => !(await shown("This device isn't paired"))))

  await p.reload()
  assert.ok(await until(() => p.run(`document.querySelector('[data-taglio][title^="taglio, connected"]') !== null`)), 'still paired')

  spawnSync(process.execPath, [CLI, 'devices', 'remove', 'all'], { cwd: p.root })
  assert.ok(await until(() => shown("This device isn't paired")), 'removed at once')
}, { host, flags: ['--lan'], skip: host ? false : 'no private network' })

browserTest('on the computer itself, a page at its own address finds the watch on localhost', async (p) => {
  fs.writeFileSync(path.join(p.root, '.taglio', 'config.json'), JSON.stringify({ origins: [new URL(p.url).origin] }))
  assert.ok(await until(() => p.run(`document.querySelector('[data-taglio][title^="taglio, connected"]') !== null`), 20))
}, { host, bundled: true, skip: host ? false : 'no private network' })

browserTest('without --lan nothing listens on the Wi-Fi', async (p) => {
  await assert.rejects(fetch(`http://${host}:${p.port}/health`))
}, { skip: host ? false : 'no private network' })
