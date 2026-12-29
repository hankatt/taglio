// Drives the real overlay in headless Chrome against a real `taglio watch`,
// with mouse and keyboard events, over the DevTools protocol. Each test has a
// project folder, a browser profile and ports of its own, so they can run side
// by side. Needs Node 22 and Chrome. CHROME names it when it's somewhere else.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

const CLI = path.join(import.meta.dirname, '../../bin/taglio.js')
const CHROME = process.env.CHROME || {
  darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  win32: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
}[process.platform] || 'google-chrome'

const PAGE = `<!DOCTYPE html><html><head><title>Demo</title><style>
body { margin: 0; font: 18px system-ui; height: 2200px; background: #0c0c0e; color: #dde }
h1 { margin: 60px 80px 20px; width: 420px }
#list { margin: 20px 80px; width: 300px; height: 160px; overflow: auto; background: #223 }
#list p { margin: 0; padding: 20px }
#buy { margin: 20px 80px; padding: 14px 30px; background: #fc0; border: 0 }
#edge { position: absolute; right: 0; top: 80px; width: 200px; height: 90px; background: #363 }
</style></head><body><h1>I led design of a new AI service</h1>
<div id="list"><p>One</p><p id="two">Two</p><p>Three</p><p>Four</p><p>Five</p></div>
<button id="buy">Buy</button><div id="edge">Edge</div>
<script type="module" src="http://HOST:PORT/overlay.js"></script></body></html>`

export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export async function until(check, seconds = 8) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await wait(100)) if (await check()) return true
  return false
}

const freePort = () =>
  new Promise((resolve) => {
    const server = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })

// One tab, by its DevTools address.
async function connect(address, url, before) {
  const socket = new WebSocket(address)
  await new Promise((resolve) => (socket.onopen = resolve))
  const waiting = new Map()
  const errors = []
  let id = 0
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data)
    if (message.id) waiting.get(message.id)(message.result || message.error)
    else if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description)
  }
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      waiting.set(++id, resolve)
      socket.send(JSON.stringify({ id, method, params }))
    })
  // Runs `code`, an expression, in the page.
  const run = async (code) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression: code, returnByValue: true, awaitPromise: true })
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description)
    return result.value
  }
  const go = async (to) => {
    await send('Page.navigate', { url: to })
    await wait(1500)
  }
  await send('Runtime.enable')
  await send('Page.enable')
  await send('Network.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 750, deviceScaleFactor: 1, mobile: false })
  if (before) await send('Page.addScriptToEvaluateOnNewDocument', { source: before })
  await go(url)
  return { send, run, go, errors, close: () => socket.close() }
}

async function setUp({ host = 'localhost', flags = [], bundled = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'taglio-browser-'))
  fs.mkdirSync(path.join(root, '.taglio'))
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"demo"}')
  const port = await freePort()
  const site = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html')
    res.end(bundled ? PAGE.replace(/<script.*<\/script>/, `<script type="module">import { mount } from 'http://localhost:${port}/client/overlay.js'\nmount({ port: ${port} })</script>`) : PAGE.replace('HOST', host).replace('PORT', port))
  })
  await new Promise((resolve) => site.listen(0, host === 'localhost' ? '127.0.0.1' : host, resolve))
  const url = `http://${host}:${site.address().port}/`

  // What the watch has printed, over every time it was started.
  const lines = []
  let watching = null
  const stopWatch = async () => {
    if (!watching) return
    const gone = new Promise((resolve) => watching.once('exit', resolve))
    watching.kill('SIGKILL')
    await gone
    watching = null
  }
  const startWatch = async () => {
    watching = spawn(process.execPath, [CLI, 'watch', '--port', port, ...flags], { cwd: root })
    let text = ''
    watching.stdout.on('data', (data) => {
      const parts = (text += data).split('\n')
      text = parts.pop()
      lines.push(...parts.filter(Boolean).map((line) => JSON.parse(line)))
    })
    await until(() => fetch(`http://localhost:${port}/health`).then((r) => r.ok, () => false))
  }
  await startWatch()

  const profile = path.join(root, 'profile')
  const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', '--no-first-run', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' })
  const portFile = path.join(profile, 'DevToolsActivePort')
  assert.ok(await until(() => fs.existsSync(portFile) && fs.readFileSync(portFile, 'utf8').includes('\n'), 15), 'Chrome started')
  const debug = `http://127.0.0.1:${fs.readFileSync(portFile, 'utf8').split('\n')[0]}/json`
  const tabs = async () => (await fetch(debug)).json()
  await until(async () => (await tabs()).some((t) => t.type === 'page'))
  const page = await connect((await tabs()).find((t) => t.type === 'page').webSocketDebuggerUrl, url)
  const { send, run } = page

  const mouse = (type, x, y, buttons = 0) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 })
  const press = async (x, y) => {
    await mouse('mouseMoved', x, y)
    await mouse('mousePressed', x, y, 1)
    await mouse('mouseReleased', x, y)
  }
  const click = async (x, y) => {
    await press(x, y)
    await wait(250)
  }
  const buttons = () => run(`[...document.querySelectorAll('button[data-taglio]')].filter((b) => !b.closest('[inert]') && b.offsetWidth).map((b) => {
    const r = b.getBoundingClientRect()
    return { text: b.textContent, label: b.getAttribute('aria-label'), x: r.x + r.width / 2, y: r.y + r.height / 2 }
  })`)
  const find = async (name) => {
    const all = await buttons()
    const found = all.find((b) => b.text === name || b.label === name)
    assert.ok(found, `no button "${name}" among ${JSON.stringify(all.map((b) => b.text || b.label))}`)
    return found
  }
  const button = async (name) => {
    const { x, y } = await find(name)
    await click(x, y)
  }
  const middle = (selector) => run(`(() => { const r = document.querySelector('${selector}').getBoundingClientRect(); return { x: r.x + 20, y: r.y + 20 } })()`)
  // Drags from corner to corner of what's in view of an element.
  const slice = async (selector) => {
    const r = await run(`(() => { const r = document.querySelector('${selector}').getBoundingClientRect(); return { x: r.x, y: r.y, right: Math.min(r.right, innerWidth - 1), bottom: r.bottom } })()`)
    await mouse('mousePressed', r.x, r.y, 1)
    await mouse('mouseMoved', r.x + 30, r.y + 20, 1)
    await mouse('mouseMoved', r.right, r.bottom, 1)
    await mouse('mouseReleased', r.right, r.bottom)
    await wait(250)
  }
  const clickOn = async (selector) => {
    const { x, y } = await middle(selector)
    await click(x, y)
  }
  const slicing = () => run(`[...document.querySelectorAll('[data-taglio]')].some((el) => el.style.cursor === 'crosshair')`)
  const pencil = () => click(36, 714)
  const type = (text) => send('Input.insertText', { text })
  const key = async (name, { command, now } = {}) => {
    const code = { Enter: 13, Escape: 27 }[name]
    const event = { key: name, code: name, windowsVirtualKeyCode: code, ...(command && { modifiers: 4 }) }
    await send('Input.dispatchKeyEvent', { type: 'keyDown', ...event, ...(name === 'Enter' && !command && { text: '\r' }) })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...event })
    if (!now) await wait(300)
  }

  return {
    ...page, port, root, url, lines, startWatch, stopWatch, mouse, press, click, buttons, find, button, middle, slice, clickOn, slicing, pencil, type, key,
    storage: `taglio:${port}`,
    reload: async (ms = 1500) => {
      await send('Page.reload')
      await wait(ms)
    },
    // The notes the watch has handed over.
    notes: () => lines.filter((line) => line.id),
    texts: () => lines.filter((line) => line.id).map((line) => line.note),
    record: (line) => JSON.parse(fs.readFileSync(line.json)),
    status: (...args) => spawnSync(process.execPath, [CLI, 'status', ...args], { cwd: root, encoding: 'utf8' }),
    // Adds an annotation for each note, on the button and the edge by turns.
    annotate: async (list) => {
      if (!(await slicing())) await pencil()
      for (const [i, note] of list.entries()) {
        await slice(i % 2 ? '#edge' : '#buy')
        await type(note)
        await button('Add')
      }
    },
    // The boxes on the page, with where the number of each is.
    marks: () => run(`[...document.querySelectorAll('[aria-label^="Edit annotation"]')].filter((tag) => tag.offsetWidth).map((tag) => {
      // The number's place by its offsets, which leave out how it arrives.
      const box = tag.parentNode.getBoundingClientRect(), round = Math.round
      return { number: tag.textContent, note: tag.title, x: round(box.x), y: round(box.y), width: round(box.width), height: round(box.height), tagX: round(box.x + tag.offsetLeft), tagY: round(box.y + tag.offsetTop) }
    })`),
    // The bars of annotations sent together.
    bars: () => run(`[...document.querySelectorAll('[aria-expanded]')].filter((b) => !b.closest('[inert]')).map((b) => {
      const card = b.parentNode.parentNode, c = card.getBoundingClientRect(), r = b.getBoundingClientRect()
      return {
        text: b.textContent.replace(/^(\\D+)/, '$1 '), open: b.getAttribute('aria-expanded') === 'true', x: r.x + 20, y: r.y + r.height / 2,
        bottom: Math.round(c.bottom), height: Math.round(c.height),
        rows: [...card.querySelectorAll('[role=listitem]')].map((row) => [...row.children].filter((el) => el.matches('span')).map((el) => el.textContent).join(' '))
      }
    })`),
    // Whether the overlay shows `text`, leaving out what's only for a screen reader.
    shown: (text) => run(`[...document.querySelectorAll('[data-taglio]')].some((el) => !el.closest('[role=status], [inert]') && el.textContent.includes(${JSON.stringify(text)}))`),
    slowUpload: (on) => send('Network.emulateNetworkConditions', { offline: false, latency: on ? 500 : 0, downloadThroughput: -1, uploadThroughput: on ? 60000 : -1 }),
    openTab: async (before) => {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank', background: true })
      const tab = await connect((await tabs()).find((t) => t.id === targetId).webSocketDebuggerUrl, url, before)
      return { ...tab, close: () => send('Target.closeTarget', { targetId }) }
    },
    end: async () => {
      page.close()
      const gone = new Promise((resolve) => chrome.once('exit', resolve))
      chrome.kill()
      await Promise.all([gone, stopWatch()])
      site.close()
      site.closeAllConnections()
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    }
  }
}

export function browserTest(name, body, { skip = false, ...options } = {}) {
  test(name, { timeout: 60000, skip }, async () => {
    const page = await setUp(options)
    try {
      await body(page)
      assert.deepEqual(page.errors, [], 'errors on the page')
    } finally {
      await page.end()
    }
  })
}
