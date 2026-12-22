// docs/recipes/linear.mjs against a stand-in for Linear's API, which answers
// the queries the recipe sends and records what it was sent.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { saveNote } from '../lib/server.js'

const RECIPE = fileURLToPath(new URL('../docs/recipes/linear.mjs', import.meta.url))
const BIN = fileURLToPath(new URL('../bin/taglio.js', import.meta.url))

function fakeLinear() {
  const seen = { graphql: [], uploads: [] }
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const body = Buffer.concat(chunks)
      const reply = (data) => res.end(JSON.stringify({ data }))
      if (req.method === 'PUT') {
        seen.uploads.push({ url: req.url, headers: req.headers, body })
        return res.end()
      }
      const { query, variables } = JSON.parse(body)
      seen.graphql.push({ auth: req.headers.authorization, query, variables })
      const base = `http://localhost:${server.address().port}`
      if (query.includes('teams')) return reply({ teams: { nodes: [{ id: 'team-1', key: 'ENG' }] } })
      if (query.includes('issueLabels')) return reply({ issueLabels: { nodes: [{ id: 'label-other', name: 'taglio', team: { id: 'team-2' } }, { id: 'label-1', name: 'Taglio', team: null }] } })
      if (query.includes('fileUpload')) {
        const name = variables.filename
        return reply({ fileUpload: { success: true, uploadFile: { uploadUrl: `${base}/put/${name}`, assetUrl: `https://uploads.example/${name}`, headers: [{ key: 'x-signed', value: 'yes' }] } } })
      }
      if (query.includes('issueCreate')) return reply({ issueCreate: { success: true, issue: { identifier: 'ENG-7', url: 'https://linear.app/x/issue/ENG-7' } } })
      res.statusCode = 400
      res.end(JSON.stringify({ errors: [{ message: 'unknown query' }] }))
    })
  })
  return new Promise((resolve) => server.listen(0, () => resolve({ server, seen, url: `http://localhost:${server.address().port}/graphql` })))
}

test('a note becomes an issue with its pictures, its details and the JSON, and the tray links to it', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'taglio-'))
  fs.mkdirSync(path.join(root, '.taglio'))
  const summary = saveNote(root, {
    note: 'Make the Buy button magenta\nIt should match the header.',
    url: '/shop',
    title: 'Shop',
    elements: [{ selector: 'main > button.buy', text: 'Buy now', component: { names: ['Card'], file: 'src/Card.jsx' } }],
    failedRequests: [{ url: '/api/prices', status: 502 }],
    captureLog: ['drew it'],
  })
  const image = path.join(root, '.taglio', `${summary.id}.png`)
  const screenshot = path.join(root, '.taglio', `${summary.id}.screen.jpg`)
  fs.writeFileSync(image, 'png')
  fs.writeFileSync(screenshot, 'jpg')

  const { server, seen, url } = await fakeLinear()
  const env = { ...process.env, TAGLIO_ID: summary.id, TAGLIO_NOTE_JSON: summary.json, TAGLIO_IMAGE: image, TAGLIO_SCREENSHOT: screenshot, TAGLIO_BIN: BIN, LINEAR_API_URL: url, LINEAR_API_KEY: 'lin_api_test', LINEAR_TEAM: 'eng', LINEAR_LABEL: 'taglio' }
  await new Promise((resolve, reject) => execFile(process.execPath, [RECIPE], { cwd: root, env }, (error) => (error ? reject(error) : resolve())))
  server.close()

  assert.ok(seen.graphql.every((call) => call.auth === 'lin_api_test'), 'a personal key goes in as it is, without Bearer')
  const create = seen.graphql.find((call) => call.query.includes('issueCreate')).variables.input
  assert.equal(create.teamId, 'team-1')
  assert.deepEqual(create.labelIds, ['label-1'], "the workspace's label, not another team's")
  assert.equal(create.title, 'Make the Buy button magenta')
  assert.match(create.description, /^It should match the header\./)
  assert.match(create.description, /!\[The window, with the slice outlined\]\(https:\/\/uploads\.example\/.+\.screen\.jpg\)/)
  assert.match(create.description, /"Buy now" in Card `src\/Card\.jsx`/)
  assert.match(create.description, /502 `\/api\/prices`/)
  assert.match(create.description, /\[The full taglio note, as JSON\]\(https:\/\/uploads\.example\/.+\.taglio\.json\)/)

  assert.equal(seen.uploads.length, 3)
  for (const upload of seen.uploads) assert.equal(upload.headers['x-signed'], 'yes', 'the headers fileUpload returned go with the PUT')
  const json = JSON.parse(seen.uploads.find((u) => u.url.endsWith('.taglio.json')).body)
  assert.equal(json.note, 'Make the Buy button magenta\nIt should match the header.')
  for (const key of ['image', 'screenshot', 'captureLog']) assert.ok(!(key in json), `${key} stays on this machine`)

  const status = JSON.parse(fs.readFileSync(path.join(root, '.taglio', `${summary.id}.status.json`), 'utf8'))
  assert.equal(status.state, 'done')
  assert.equal(status.message, 'In Linear as ENG-7: https://linear.app/x/issue/ENG-7')
})
