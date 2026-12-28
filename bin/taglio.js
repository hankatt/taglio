#!/usr/bin/env node
// taglio's command line. Run it from your project's root.
//
//   taglio init                          set taglio up in this project
//   taglio watch [--port N]              connect the page to this terminal
//   taglio status <id> <state> [text]    mark a note processing, done or failed

import path from 'node:path'
import { init, configuredPort, portFor, readPackage, detect } from '../lib/init.js'
import { createServer, setStatus, unhandled, projectName, readNote, VERSION } from '../lib/server.js'
import { watchApple, bundleId } from '../lib/apple.js'
import { noteHook } from '../lib/hook.js'

const root = process.cwd()
const [command, ...args] = process.argv.slice(2)

const flag = (name) => {
  const i = args.indexOf(`--${name}`)
  return i === -1 ? null : args[i + 1]
}

function portHere() {
  return Number(flag('port')) || Number(process.env.TAGLIO_PORT) || configuredPort(root) || portFor(readPackage(root)?.name || path.basename(root))
}

function watch() {
  const port = portHere()
  const project = projectName(root)
  // A person at a terminal gets readable lines; Claude Code, reading the
  // output through a pipe, gets one line of JSON per note.
  const human = process.stdout.isTTY && !args.includes('--json')
  const print = (summary) => {
    if (!human) return process.stdout.write(JSON.stringify(summary) + '\n')
    const place = summary.url || summary.screen
    const where = place ? ` on ${summary.platform ? `${summary.platform}, ` : ''}${place}` : ''
    process.stdout.write(`\n● ${summary.note || '(no note)'}${where}\n  ${summary.json}${summary.image ? `\n  ${summary.image}` : ''}\n`)
  }
  // The project's own command for each note, from .taglio/config.json's
  // onNote (lib/hook.js).
  const hook = noteHook(root)
  if (hook) process.stderr.write(`taglio: running \`${hook.command}\` for each note.\n`)
  // Where a note goes is the sender's choice, carried on the note itself.
  //
  // `claude` prints it, which is how the session hears about it. Anything else is the project's
  // own command's to deal with: the Linear recipe in docs/recipes, or whatever is configured as
  // onNote. A note that went to the tracker is not also handed to the session, because choosing
  // the tracker is precisely saying this one is not for now.
  //
  // A note with no destination predates the choice and is treated as `claude`, which is what
  // taglio did for every note before there was anywhere else to send one.
  const say = (summary) => {
    const destination = readNote(root, summary.id)?.destination || 'claude'
    if (destination === 'claude') {
      print(summary)
      hook?.(summary)
      return
    }
    if (!hook) {
      process.stderr.write(`taglio: ${summary.id} is addressed to ${destination}, but no onNote command is set in .taglio/config.json.\n`)
      setStatus(root, summary.id, 'failed', `Nothing is set up to handle ${destination}`)
      return
    }
    hook(summary)
  }

  // An iOS app's notes come through its container, not the network.
  if (detect(root).kind === 'ios') {
    const bundle = bundleId(root)
    if (!bundle) {
      console.error("taglio: couldn't find the app's bundle ID in the Xcode project. Add it to .taglio/config.json as { \"bundleId\": \"com.example.app\" }.")
      process.exit(1)
    }
    if (human) console.log(`taglio ${VERSION}, watching ${project} (${bundle}) in booted simulators and on iPhones Xcode is connected to. Notes show here. Ctrl+C stops.`)
    else process.stdout.write(JSON.stringify({ watching: project, app: bundle, root }) + '\n')
    for (const summary of unhandled(root)) say(summary)
    const apple = watchApple({ root, bundle, onNote: say })
    const stop = () => {
      apple.stop()
      process.exit(0)
    }
    process.on('SIGINT', stop)
    process.on('SIGTERM', stop)
    return
  }

  const onCancel = (line) => process.stdout.write(human ? `\n○ Cancelled: ${line.note || '(no note)'}\n` : JSON.stringify(line) + '\n')
  const server = createServer({ root, port, onNote: say, onCancel })
  server.on('error', (error) => {
    if (error.code === 'EADDRINUSE') {
      console.error(`taglio: port ${port} is taken. Another \`taglio watch\` may already be running for this project, or another program uses the port. Use --port to pick another, and the same port in the app's mount({ port }).`)
      process.exit(1)
    }
    throw error
  })
  server.listen(port, '127.0.0.1', () => {
    if (human) console.log(`taglio ${VERSION}, watching ${project} on http://localhost:${port}. Notes from the page show here. Ctrl+C stops.`)
    else process.stdout.write(JSON.stringify({ watching: project, port, root }) + '\n')
    // Notes saved while nothing was watching, so none is lost.
    for (const summary of unhandled(root)) say(summary)
  })
  const stop = () => server.close(() => process.exit(0))
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
}

function status() {
  const [id, state, ...rest] = args
  if (!/^[\w-]+$/.test(id || '') || !['processing', 'done', 'failed'].includes(state)) {
    console.error('Usage: taglio status <id> <processing|done|failed> [message]')
    process.exit(1)
  }
  // Claude marks a note before starting it, so this is where it finds out that
  // one was cancelled while it was busy.
  if (!setStatus(root, id, state, rest.join(' '))) {
    console.error(`${id}: the user cancelled this note. Skip it, and undo anything you've already changed for it.`)
    process.exit(1)
  }
  console.log(`${id}: ${state}`)
}

const help = `taglio ${VERSION}: slice part of your running app, add a note, send both to your terminal.

  npx @taglio/cli init  set it up in this project (run once)
  npx taglio watch      connect the page to this terminal and print its notes
  npx taglio status <id> <processing|done|failed> [message]

In Claude Code, /taglio starts the watch for you and works through each note.`

if (command === 'init') init(root)
else if (command === 'watch') watch()
else if (command === 'status') status()
else if (command === '--version' || command === '-v') console.log(VERSION)
else {
  console.log(help)
  if (command && command !== 'help' && command !== '--help' && command !== '-h') process.exit(1)
}
