// Runs the project's own command for each note, when .taglio/config.json
// names one:
//
//   { "onNote": "sh scripts/send-note.sh" }
//
// taglio runs it in the project's root with the note's details in the
// environment, never in the command itself, so nothing typed in a note can
// change what runs:
//
//   TAGLIO_ID          the note's id
//   TAGLIO_NOTE_JSON   the path of the note's JSON (docs/note-format.md)
//   TAGLIO_IMAGE       the path of the slice's PNG, or empty
//   TAGLIO_SCREENSHOT  the path of the whole window's JPEG, or empty
//   TAGLIO_ROOT        the project's root
//   TAGLIO_BIN         the path of taglio's command, to run as
//                      `node "$TAGLIO_BIN" status <id> <state> [message]`
//
// What the command does with the note is up to it. To show its progress in
// the page's tray or the app's pill, it runs `taglio status <id> <state>`. A
// note it leaves without a status is handed to it again the next time
// `taglio watch` starts, so a send that failed is tried again.
//
// The command's output goes to stderr, so the watch's own output stays one
// line of JSON per note for whatever reads it.

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { notesDir } from './server.js'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'taglio.js')

export function noteHook(root) {
  let command = null
  try {
    command = JSON.parse(fs.readFileSync(path.join(notesDir(root), 'config.json'), 'utf8')).onNote
  } catch {}
  if (typeof command !== 'string' || !command.trim()) return null

  const hook = (summary) => {
    const child = spawn(command, {
      cwd: root,
      shell: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        TAGLIO_ID: summary.id,
        TAGLIO_NOTE_JSON: summary.json,
        TAGLIO_IMAGE: summary.image || '',
        TAGLIO_SCREENSHOT: summary.screenshot || '',
        TAGLIO_ROOT: root,
        TAGLIO_BIN: BIN
      }
    })
    const relay = (chunk) => {
      for (const line of String(chunk).split('\n')) if (line.trim()) process.stderr.write(`taglio onNote ${summary.id}: ${line}\n`)
    }
    child.stdout.on('data', relay)
    child.stderr.on('data', relay)
    child.on('error', (error) => process.stderr.write(`taglio onNote ${summary.id}: couldn't run ${command}: ${error.message}\n`))
    child.on('exit', (code) => {
      if (code) process.stderr.write(`taglio onNote ${summary.id}: ${command} exited with ${code}\n`)
    })
    return child
  }
  hook.command = command
  return hook
}
