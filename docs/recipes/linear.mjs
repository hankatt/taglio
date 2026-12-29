// Files each taglio note as a Linear issue. A recipe, not part of taglio:
// copy it into your project, or run it from node_modules, as the onNote
// command in .taglio/config.json:
//
//   { "onNote": "LINEAR_TEAM=ENG node node_modules/@taglio/cli/docs/recipes/linear.mjs" }
//
// The issue's title is the note's first line. Its description has the rest
// of the note, the window's screenshot with the slice outlined, and what
// taglio found: the page or screen, its settings, the elements under the
// slice and what went wrong before it. The full note is attached as JSON,
// for an agent or a script to read later. taglio's tray, or the app's pill,
// then links to the issue.
//
// Settings, from the environment:
//
//   LINEAR_TEAM     the team's key, like ENG
//   LINEAR_API_KEY  a personal API key, from your Linear account's Security &
//                   access settings. On a Mac it can live in the keychain instead:
//                   security add-generic-password -s linear -a "$USER" -w
//   LINEAR_LABEL    a label to add, like taglio, if the workspace has one
//   LINEAR_DRY_RUN  1 prints the issue instead of filing it
//
// docs/recipes/linear.md says more. Needs Node 18 or later.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const API = process.env.LINEAR_API_URL || 'https://api.linear.app/graphql'
const { TAGLIO_ID: id, TAGLIO_NOTE_JSON: noteFile, TAGLIO_IMAGE, TAGLIO_SCREENSHOT, TAGLIO_BIN, LINEAR_TEAM, LINEAR_LABEL } = process.env
const DRY = process.env.LINEAR_DRY_RUN === '1'
// How many elements the description lists. The JSON has them all.
const ELEMENTS = 8

const status = (state, message) => {
  if (TAGLIO_BIN) execFileSync(process.execPath, [TAGLIO_BIN, 'status', id, state, message], { stdio: 'inherit' })
}

function fail(message) {
  console.error(message)
  status('failed', message)
  process.exit(1)
}

function apiKey() {
  if (process.env.LINEAR_API_KEY) return process.env.LINEAR_API_KEY
  if (process.platform !== 'darwin') return null
  try {
    return execFileSync('security', ['find-generic-password', '-s', 'linear', '-w'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return null
  }
}

// ------------------------------------------------------------ the issue

// A Swift type without its module or generic parameters, so
// UIHostingController<ModifiedContent<...>> reads as UIHostingController.
const bare = (type) =>
  String(type || '')
    .replace(/<.*$/, '')
    .replace(/^\w+\./, '')

// Markdown that shows text as it is.
const md = (text) => String(text ?? '').replace(/([\\`*_[\]<>#|])/g, '\\$1')

export function title(note) {
  const first = String(note.note || '').split('\n')[0].trim()
  const where = note.platform === 'ios' ? bare(note.navigation?.at(-1)?.type || note.screen) : note.url
  const text = first || `Note on ${where || 'the app'}`
  return text.length > 80 ? `${text.slice(0, 79)}…` : text
}

// The description, with the pictures and the JSON at the links given.
export function description(note, { screenshot, slice, json } = {}) {
  const ios = note.platform === 'ios'
  const env = note.environment || {}
  const rest = String(note.note || '')
    .split('\n')
    .slice(1)
    .join('\n')
    .trim()
  const where = [
    ios && note.app && `App: ${note.app.name || note.app.bundleId} ${note.app.version || ''}${note.app.build ? ` (${note.app.build})` : ''}`,
    ios && note.device && `Device: ${note.device.model}, ${note.device.system}, ${note.device.width} × ${note.device.height} pt`,
    ios &&
      `Screen: ${
        (note.navigation || [])
          .map((step) => `${bare(step.type)}${step.title ? ` "${step.title}"` : ''}${step.tab != null ? ` tab ${step.tab}` : ''}${step.presented ? ' (presented)' : ''}`)
          .join(' › ') || bare(note.screen)
      }`,
    !ios && note.url && `Page: ${note.url}${note.title ? ` (${note.title})` : ''}`,
    !ios && note.viewport && `Window: ${note.viewport.width} × ${note.viewport.height}, scrolled ${note.viewport.scrollY || 0}`,
    `Settings: ${
      (ios
        ? [env.colorScheme, env.textSize && `text size ${env.textSize}`, env.language, env.orientation, env.reduceMotion && 'reduce motion', env.boldText && 'bold text']
        : [env.colorScheme, env.language, env.pixelRatio && `${env.pixelRatio}x`, env.reducedMotion && 'reduced motion']
      )
        .filter(Boolean)
        .join(', ') || 'not known'
    }`,
    note.git && `Code: ${note.git.branch || 'detached'} at ${String(note.git.commit || '').slice(0, 7)}${note.git.changed ? `, ${note.git.changed} uncommitted file${note.git.changed === 1 ? '' : 's'}` : ''}`,
  ].filter(Boolean)

  const elements = (note.elements || []).slice(0, ELEMENTS).map((el) =>
    ios
      ? `${md(el.kind)}${el.label ? ` "${md(el.label)}"` : ''}${el.value ? ` = ${md(el.value)}` : ''}${el.identifier ? ` \`${el.identifier}\`` : ''}`
      : `${el.text ? `"${md(el.text.slice(0, 60))}"` : `\`${el.selector}\``}${el.component ? ` in ${md(el.component.names?.[0] || '')} \`${el.component.file || ''}${el.component.line ? `:${el.component.line}` : ''}\`` : ''}`
  )
  const more = (note.elements || []).length - elements.length
  const views = [...new Set((note.views || []).map((view) => bare(view.type)))]
  const problems = [
    ...(note.errors || []).map((e) => `${md(e.message)}${e.source ? ` (\`${e.source}\`)` : ''}`),
    ...(note.failedRequests || []).map((r) => `${r.status} \`${r.url}\``),
  ]

  const list = (items) => items.map((item) => `- ${item}`).join('\n')
  return [
    rest && md(rest),
    note.textChange && `**Text**\n\nNow: ${md(note.textChange.before)}\n\nChange to: ${md(note.textChange.after) || '(nothing, remove it)'}`,
    screenshot && `![The window, with the slice outlined](${screenshot})`,
    !screenshot && slice && `![The slice](${slice})`,
    `**Where**\n\n${list(where.map(md))}`,
    elements.length && `**Under the slice**\n\n${list(elements)}${more > 0 ? `\n\nand ${more} more in the JSON.` : ''}`,
    views.length && `**The app's own views**\n\n${views.map((v) => `\`${v}\``).join(', ')}`,
    problems.length && `**Went wrong before the slice**\n\n${list(problems)}`,
    [screenshot && slice && `[The slice on its own](${slice})`, json && `[The full taglio note, as JSON](${json})`].filter(Boolean).join(' · '),
    `Filed by taglio from note ${note.id}.`,
  ]
    .filter(Boolean)
    .join('\n\n')
}

// The note as it's attached: without the paths on this machine or the log of
// how the pictures were drawn.
export function shareable(note) {
  const { image, screenshot, captureLog, ...rest } = note
  return rest
}

// ---------------------------------------------------------------- Linear

async function graphql(key, query, variables) {
  const res = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: key }, body: JSON.stringify({ query, variables }) })
  const body = await res.json().catch(() => ({}))
  if (!res.ok || body.errors) throw new Error(body.errors?.[0]?.message || `Linear answered ${res.status}`)
  return body.data
}

// Uploads a file to Linear's storage and returns its URL, which only people
// in the workspace can open.
async function upload(key, file, contentType, data = fs.readFileSync(file)) {
  const { fileUpload } = await graphql(
    key,
    `mutation ($contentType: String!, $filename: String!, $size: Int!) {
      fileUpload(contentType: $contentType, filename: $filename, size: $size) {
        success
        uploadFile { uploadUrl assetUrl headers { key value } }
      }
    }`,
    { contentType, filename: path.basename(file), size: data.length }
  )
  const { uploadUrl, assetUrl, headers } = fileUpload.uploadFile
  const res = await fetch(uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Type': contentType, 'Cache-Control': 'public, max-age=31536000', ...Object.fromEntries(headers.map((h) => [h.key, h.value])) },
    body: data,
  })
  if (!res.ok) throw new Error(`Uploading ${path.basename(file)} failed with ${res.status}`)
  return assetUrl
}

async function file(note) {
  const key = apiKey()
  if (!key) fail('No Linear API key. Set LINEAR_API_KEY, or add it to the keychain as "linear".')
  const { teams } = await graphql(key, `{ teams(first: 250) { nodes { id key } } }`)
  const team = teams.nodes.find((t) => t.key.toLowerCase() === LINEAR_TEAM.toLowerCase())
  if (!team) fail(`No team with the key ${LINEAR_TEAM} in this Linear workspace.`)
  let labelIds
  if (LINEAR_LABEL) {
    const { issueLabels } = await graphql(key, `{ issueLabels(first: 250) { nodes { id name team { id } } } }`)
    const label = issueLabels.nodes.find((l) => l.name.toLowerCase() === LINEAR_LABEL.toLowerCase() && (!l.team || l.team.id === team.id))
    if (label) labelIds = [label.id]
    else console.error(`No label called ${LINEAR_LABEL} for ${LINEAR_TEAM}, so the issue has none.`)
  }

  const links = {}
  if (TAGLIO_SCREENSHOT && fs.existsSync(TAGLIO_SCREENSHOT)) links.screenshot = await upload(key, TAGLIO_SCREENSHOT, 'image/jpeg')
  if (TAGLIO_IMAGE && fs.existsSync(TAGLIO_IMAGE)) links.slice = await upload(key, TAGLIO_IMAGE, 'image/png')
  links.json = await upload(key, `${note.id}.taglio.json`, 'application/json', Buffer.from(JSON.stringify(shareable(note), null, 2)))

  const { issueCreate } = await graphql(
    key,
    `mutation ($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { identifier url } } }`,
    { input: { teamId: team.id, title: title(note), description: description(note, links), ...(labelIds && { labelIds }) } }
  )
  return issueCreate.issue
}

// ------------------------------------------------------------------- run

if (fileURLToPath(import.meta.url) === path.resolve(process.argv[1] || '')) {
  if (!id || !noteFile) {
    console.error('Run this from taglio, as the onNote command in .taglio/config.json.')
    process.exit(1)
  }
  const note = JSON.parse(fs.readFileSync(noteFile, 'utf8'))
  if (DRY) {
    console.log(`# ${title(note)}\n\n${description(note, { screenshot: TAGLIO_SCREENSHOT && 'screenshot.jpg', slice: TAGLIO_IMAGE && 'slice.png', json: 'note.json' })}`)
    process.exit(0)
  }
  if (!LINEAR_TEAM) fail('Set LINEAR_TEAM to the team key, like ENG, in the onNote command.')
  try {
    const issue = await file(note)
    status('done', `In Linear as ${issue.identifier}: ${issue.url}`)
  } catch (error) {
    fail(`Linear: ${error.message}`)
  }
}
