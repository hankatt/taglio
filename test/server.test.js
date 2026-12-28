import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer, setStatus, unhandled, saveNote } from '../lib/server.js'

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

async function withServer(fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'taglio-'))
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'demo-app' }))
  const notes = []
  const cancels = []
  const server = createServer({ root, port: 0, onNote: (n) => notes.push(n), onCancel: (c) => cancels.push(c) })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    await fn({ root, base, notes, cancels })
  } finally {
    server.close()
  }
}

const post = (base, origin, body) =>
  fetch(`${base}/notes`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

test('health names the project', async () => {
  await withServer(async ({ base }) => {
    const health = await (await fetch(`${base}/health`)).json()
    assert.equal(health.ok, true)
    assert.equal(health.project, 'demo-app')
  })
})

test('a note from localhost is saved and reported, with its picture', async () => {
  await withServer(async ({ root, base, notes }) => {
    const res = await post(base, 'http://localhost:5173', { note: 'Make it yellow', url: '/', png: PNG, elements: [] })
    const body = await res.json()
    assert.equal(res.status, 200)
    assert.equal(body.ok, true)
    assert.equal(res.headers.get('access-control-allow-origin'), 'http://localhost:5173')
    assert.equal(notes.length, 1)
    assert.equal(notes[0].note, 'Make it yellow')
    const record = JSON.parse(fs.readFileSync(notes[0].json, 'utf8'))
    assert.equal(record.png, undefined)
    assert.ok(fs.existsSync(record.image))
    assert.ok(record.image.startsWith(path.join(root, '.taglio')))
  })
})

test('a note from another website is refused', async () => {
  await withServer(async ({ base, notes }) => {
    const res = await post(base, 'https://evil.example', { note: 'rm -rf' })
    assert.equal(res.status, 403)
    assert.equal(res.headers.get('access-control-allow-origin'), null)
    assert.equal(notes.length, 0)
  })
})

test('an origin listed in config.json may send notes', async () => {
  await withServer(async ({ root, base, notes }) => {
    fs.mkdirSync(path.join(root, '.taglio'), { recursive: true })
    fs.writeFileSync(path.join(root, '.taglio', 'config.json'), JSON.stringify({ origins: ['https://staging.example.com'] }))
    const res = await post(base, 'https://staging.example.com', { note: 'Hi' })
    assert.equal(res.status, 200)
    assert.equal(notes.length, 1)
  })
})

test('status goes from queued to what taglio status wrote', async () => {
  await withServer(async ({ root, base }) => {
    const { id } = await (await post(base, 'http://localhost:3000', { note: 'x' })).json()
    const ask = async () => (await (await fetch(`${base}/status?ids=${id}`, { headers: { Origin: 'http://localhost:3000' } })).json())[id]
    assert.equal((await ask()).state, 'queued')
    setStatus(root, id, 'done', 'Changed it')
    assert.deepEqual({ ...(await ask()), at: undefined }, { state: 'done', message: 'Changed it', at: undefined })
  })
})

test('notes never given a status are picked up again, oldest first', async () => {
  await withServer(async ({ root, base }) => {
    const a = (await (await post(base, 'http://localhost:3000', { note: 'first' })).json()).id
    await new Promise((r) => setTimeout(r, 5))
    const b = (await (await post(base, 'http://localhost:3000', { note: 'second' })).json()).id
    setStatus(root, a, 'done')
    assert.deepEqual(unhandled(root).map((n) => n.id), [b])
  })
})

test('the overlay is served for script tags, with the screenshot library beside it', async () => {
  await withServer(async ({ base }) => {
    const entry = await (await fetch(`${base}/overlay.js`)).text()
    assert.match(entry, /mount\(\{ port: \d+, server: new URL\(import\.meta\.url\)\.origin \}\)/)
    const overlay = await (await fetch(`${base}/client/overlay.js`)).text()
    assert.match(overlay, /from '\.\/modern-screenshot\.js'/)
    const lib = await fetch(`${base}/client/modern-screenshot.js`)
    assert.equal(lib.status, 200)
    assert.match(await lib.text(), /domToPng/)
  })
})

test('a note from the iOS app, with no Origin, is taken when it names itself', async () => {
  await withServer(async ({ base, notes }) => {
    const res = await fetch(`${base}/notes`, {
      method: 'POST',
      headers: { 'X-Taglio-Client': 'ios', 'Content-Type': 'application/json' },
      body: JSON.stringify({ note: 'Bigger title', platform: 'ios', screen: 'ContentView', png: PNG })
    })
    assert.equal(res.status, 200)
    assert.equal(notes[0].platform, 'ios')
    assert.equal(notes[0].screen, 'ContentView')
    const status = await fetch(`${base}/status?ids=${notes[0].id}`, { headers: { 'X-Taglio-Client': 'ios' } })
    assert.equal(status.status, 200)
  })
})

test('a request with neither an Origin nor the app header is refused', async () => {
  await withServer(async ({ base, notes }) => {
    const res = await fetch(`${base}/notes`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"note":"x"}' })
    assert.equal(res.status, 403)
    assert.equal(notes.length, 0)
  })
})

test('a note from an iOS app keeps its own id, so its status finds its way back', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'taglio-'))
  const note = saveNote(root, { note: 'Bigger title', platform: 'ios', screen: 'Feed', png: PNG }, { id: '2026-10-23T07-23-29-813Z', origin: 'ios app on iPhone' })
  assert.equal(note.id, '2026-10-23T07-23-29-813Z')
  assert.equal(note.platform, 'ios')
  assert.ok(fs.existsSync(path.join(root, '.taglio', '2026-10-23T07-23-29-813Z.png')))
  assert.deepEqual(unhandled(root).map((n) => n.id), ['2026-10-23T07-23-29-813Z'])
  // An id that could reach outside .taglio/ is replaced.
  assert.match(saveNote(root, { note: 'x' }, { id: '../../etc' }).id, /^\d{4}-/)
})

const JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q=='

test('a note has the format, the window picture, and the checkout without credentials', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'taglio-'))
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { stdio: 'ignore' })
  git('init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(root, 'a.txt'), 'a')
  git('add', '.')
  git('-c', 'user.email=test@example.com', '-c', 'user.name=Test', 'commit', '-qm', 'first')
  git('remote', 'add', 'origin', 'https://someone:s3cret@github.com/example/app.git')
  fs.writeFileSync(path.join(root, 'b.txt'), 'b')
  const element = { selector: 'button.buy', component: { names: ['Card'], file: path.join(root, 'src', 'Card.jsx'), line: 4 } }
  const note = saveNote(root, { note: 'Bigger', png: PNG, screenshot: JPEG, elements: [element] })
  const record = JSON.parse(fs.readFileSync(note.json, 'utf8'))
  assert.equal(record.format, 1)
  assert.equal(record.screenshot, path.join(root, '.taglio', `${record.id}.screen.jpg`))
  assert.equal(note.screenshot, record.screenshot)
  assert.ok(fs.existsSync(record.screenshot))
  assert.equal(record.git.remote, 'https://github.com/example/app.git')
  assert.equal(record.git.branch, 'main')
  assert.match(record.git.commit, /^[0-9a-f]{40}$/)
  assert.equal(record.git.changed, 2)
  assert.equal(record.elements[0].component.file, path.join('src', 'Card.jsx'))
  assert.ok(!JSON.stringify(record).includes('s3cret'))
})

test('a note outside a git repository has no git details', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'taglio-'))
  const record = JSON.parse(fs.readFileSync(saveNote(root, { note: 'x' }).json, 'utf8'))
  assert.equal(record.git, null)
  assert.equal(record.screenshot, null)
})

test('style changes are saved with their files from the root, counted for the terminal, and served', async () => {
  await withServer(async ({ root, base, notes }) => {
    const styleChanges = [{ selector: '.a', within: [], file: path.join(root, 'src/a.css'), changes: [{ property: 'gap', before: '1px', after: '4px' }] }]
    const res = await post(base, 'http://localhost:5173', { note: '1 style change from the inspector', url: '/', elements: [], styleChanges })
    assert.equal((await res.json()).ok, true)
    assert.equal(notes[0].styleChanges, 1)
    assert.equal(notes[0].image, null)
    const saved = JSON.parse(fs.readFileSync(notes[0].json, 'utf8'))
    assert.equal(saved.styleChanges[0].file, 'src/a.css')
    assert.equal(saved.styleChanges[0].changes[0].after, '4px')
    assert.match(await (await fetch(`${base}/client/styles.js`)).text(), /createStyleWatch/)
    assert.match(await (await fetch(`${base}/client/glass.js`)).text(), /export function glass/)
  })
})

test('an annotation says which of how many it is, in the file and on the line', async () => {
  await withServer(async ({ root, base, notes }) => {
    const ids = []
    for (const number of [1, 2]) {
      const res = await post(base, 'http://localhost:5173', { note: `n${number}`, elements: [], annotation: { number, of: 2 } })
      ids.push((await res.json()).id)
    }
    assert.equal(new Set(ids).size, 2)
    assert.deepEqual(notes.map((n) => n.annotation), [{ number: 1, of: 2 }, { number: 2, of: 2 }])
    const saved = JSON.parse(fs.readFileSync(path.join(root, '.taglio', `${ids[1]}.json`), 'utf8'))
    assert.deepEqual(saved.annotation, { number: 2, of: 2 })
    await post(base, 'http://localhost:5173', { note: 'alone', elements: [] })
    assert.equal('annotation' in notes[2], false)
  })
})

test('a note can be cancelled until it is started, and the terminal hears of it once', async () => {
  await withServer(async ({ root, base, notes, cancels }) => {
    const origin = 'http://localhost:5173'
    const cancel = (id, from = origin) =>
      fetch(`${base}/cancel`, { method: 'POST', headers: { Origin: from, 'Content-Type': 'application/json' }, body: JSON.stringify({ id }) })
    await post(base, origin, { note: 'one', elements: [] })
    await new Promise((resolve) => setTimeout(resolve, 5))
    await post(base, origin, { note: 'two', elements: [] })
    const [one, two] = notes.map((n) => n.id)
    assert.equal((await cancel(one, 'https://example.com')).status, 403)
    assert.equal((await cancel('nothing')).status, 404)
    assert.equal((await cancel('../package')).status, 404)
    assert.equal((await (await cancel(one)).json()).state, 'cancelled')
    await cancel(one)
    assert.deepEqual(cancels, [{ cancelled: one, note: 'one' }])
    assert.deepEqual(unhandled(root).map((n) => n.id), [two])
    setStatus(root, two, 'processing')
    assert.equal((await (await cancel(two)).json()).state, 'processing')
    assert.equal(cancels.length, 1)
    const cli = path.join(import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname), '../bin/taglio.js')
    assert.throws(() => execFileSync('node', [cli, 'status', one, 'processing'], { cwd: root, stdio: 'pipe' }), /cancelled this note/)
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, '.taglio', `${one}.status.json`), 'utf8')).state, 'cancelled')
  })
})

test('a note sent twice arrives once, under the name the page gave it', async () => {
  await withServer(async ({ root, base, notes }) => {
    const origin = 'http://localhost:5173'
    const key = '2026-12-28T11-38-22-078Z-k3f9'
    const first = await (await post(base, origin, { key, note: 'one', elements: [] })).json()
    const second = await (await post(base, origin, { key, note: 'one', elements: [] })).json()
    assert.deepEqual([first.id, second.id, notes.length], [key, key, 1])
    assert.equal('key' in JSON.parse(fs.readFileSync(notes[0].json, 'utf8')), false)
    for (const bad of ['config', '../package', `${key}/x`, 7]) {
      const { id } = await (await post(base, origin, { key: bad, note: 'two', elements: [] })).json()
      assert.match(id, /^\d{4}-[\dTZ-]+$/)
    }
    assert.equal(fs.existsSync(path.join(root, '.taglio', 'config.json')), false)
  })
})

test('cancel leaves config.json alone and survives a note it cannot read', async () => {
  await withServer(async ({ root, base, cancels }) => {
    const dir = path.join(root, '.taglio')
    fs.mkdirSync(dir)
    fs.writeFileSync(path.join(dir, 'config.json'), '{}')
    fs.writeFileSync(path.join(dir, 'broken.json'), '{')
    const cancel = async (id) =>
      (await fetch(`${base}/cancel`, { method: 'POST', headers: { Origin: 'http://localhost:5173' }, body: JSON.stringify({ id }) })).status
    assert.deepEqual([await cancel('config'), await cancel('broken'), cancels.length], [404, 500, 0])
    assert.deepEqual(fs.readdirSync(dir).sort(), ['broken.json', 'config.json'])
    assert.equal((await fetch(`${base}/health`)).status, 200)
  })
})

test('a status is not set on a cancelled note, and is replaced on another', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'taglio-'))
  assert.equal(setStatus(root, 'a', 'cancelled'), true)
  assert.equal(setStatus(root, 'a', 'processing'), false)
  assert.equal(setStatus(root, 'b', 'processing'), true)
  assert.equal(setStatus(root, 'b', 'done', 'ok'), true)
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, '.taglio', 'b.status.json'), 'utf8')).state, 'done')
  assert.deepEqual(fs.readdirSync(path.join(root, '.taglio')).sort(), ['a.status.json', 'b.status.json'])
})

test('a status is written where the volume has no hard links', (t) => {
  t.mock.method(fs, 'linkSync', () => {
    throw Object.assign(new Error('not supported'), { code: 'ENOTSUP' })
  })
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'taglio-'))
  assert.equal(setStatus(root, 'a', 'cancelled'), true)
  assert.equal(setStatus(root, 'a', 'processing'), false)
  assert.equal(setStatus(root, 'b', 'processing'), true)
  assert.equal(setStatus(root, 'b', 'done'), true)
  assert.deepEqual(fs.readdirSync(path.join(root, '.taglio')).sort(), ['a.status.json', 'b.status.json'])
})

test('a note over the limit gets an answer rather than a dropped connection', async () => {
  await withServer(async ({ base, notes }) => {
    const res = await post(base, 'http://localhost:5173', { note: 'big', png: 'A'.repeat(41 * 1024 * 1024) })
    assert.equal(res.status, 400)
    assert.match((await res.json()).error, /too large/)
    assert.equal(notes.length, 0)
  })
})
