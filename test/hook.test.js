import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { noteHook } from '../lib/hook.js'
import { saveNote } from '../lib/server.js'

const project = (config) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'taglio-'))
  fs.mkdirSync(path.join(root, '.taglio'))
  if (config) fs.writeFileSync(path.join(root, '.taglio', 'config.json'), JSON.stringify(config))
  return root
}

test('no onNote in config.json, no hook', () => {
  assert.equal(noteHook(project()), null)
  assert.equal(noteHook(project({ origins: [] })), null)
})

test('the hook runs in the root with the note in its environment, and the note never reaches the shell', async () => {
  const script = "require('fs').writeFileSync('ran.json', JSON.stringify({ id: process.env.TAGLIO_ID, json: process.env.TAGLIO_NOTE_JSON, root: process.env.TAGLIO_ROOT, bin: process.env.TAGLIO_BIN, cwd: process.cwd() }))"
  const root = project({ onNote: `node -e "${script}"` })
  const summary = saveNote(root, { note: '$(touch pwned) `touch pwned2`; touch pwned3' })
  const child = noteHook(root)(summary)
  await new Promise((resolve) => child.on('exit', resolve))
  const ran = JSON.parse(fs.readFileSync(path.join(root, 'ran.json'), 'utf8'))
  assert.equal(ran.id, summary.id)
  assert.equal(ran.json, summary.json)
  assert.equal(ran.root, root)
  assert.ok(fs.existsSync(ran.bin) && ran.bin.endsWith(path.join('bin', 'taglio.js')))
  assert.equal(fs.realpathSync(ran.cwd), fs.realpathSync(root))
  for (const name of ['pwned', 'pwned2', 'pwned3']) assert.ok(!fs.existsSync(path.join(root, name)))
})
