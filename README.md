# taglio

Point at your running app instead of describing it.

**[See it work and try it on the taglio website](https://hankatt.github.io/taglio/)**

Slice the part of the screen you mean, write a note, and taglio sends it to your terminal with a
picture of the slice and the elements under it. In Claude Code, the `/taglio` command picks each
note up and makes the change, and your app shows the note go from Sent to Processing to Done.

- **Web apps** in React, Vue, Svelte, Next.js or plain HTML. Press the pencil in the corner. Notes
  carry each element's selector, text and computed styles.
- **iOS apps** in SwiftUI or UIKit. Hold three fingers on the screen, in the simulator or on your
  iPhone. Notes carry each element's accessibility label, identifier and frame.

```sh
npx @taglio/cli init
```

taglio runs only on your machine and only in development builds. It never ships in a production
build. taglio itself sends nothing over the internet, and notes stay in your project's `.taglio/`
folder until Claude Code reads them.

## Set up

taglio is set up one project at a time, by you. Nothing is installed for the whole machine. You
need Node 18 or later and Claude Code.

### Web apps

In your project's folder:

```sh
npx @taglio/cli init
```

`init` installs taglio as a dev dependency, finds your framework and loads the pencil in the
development build only. It also gives the project its own port, adds `.taglio/` to `.gitignore` and
adds the `/taglio` command to the project's Claude Code. It works with Vite (React, Vue, Svelte and
others on Vite), Next.js (app and pages router), Create React App and plain HTML.

Then:

1. Start your dev server and open the app. A magenta pencil sits in the bottom left corner.
2. Open Claude Code in the project folder and type `/taglio`. The dot on the pencil turns green.
3. Press the pencil, or Alt+Shift+S. Drag round what you mean, or click something without text, like an image. Type the
   note and press Enter. Esc cancels. While the
   pencil is on, it's white with a cross. Press it again, or Esc, to turn it off.

You can start slicing before step 2. Notes wait in the browser, through reloads, and go to the
terminal as soon as it connects.

#### Sending several at once

Press Add instead of Send, and the slice stays on the page with a number on its corner. Slice the
next thing, and press Send all when you've marked everything. Claude Code gets each as a note of its
own, in order. Once you have an annotation, Enter adds and Cmd+Enter (Ctrl+Enter on Windows and
Linux) sends them all. Before you send, press a number to change or remove its note. Esc stops slicing and
keeps your annotations, so you can use the page and press the pencil again to add more. They stay
through a reload, in the same tab. Clear and Remove can be undone for 6 seconds.

#### Changing text by typing on it

With the pencil on, click some text instead of dragging. The cursor turns into a text cursor and an
outline shows what you'd change. Type the new wording right there. Two squares sit at its corner. The
blue tick, or Enter, keeps the change as a numbered annotation, and the X, or Esc, puts the old text
back. Then click the next text, or drag to slice. To write a note about some text, drag round it.
Claude Code gets the exact old and new text with the element and its pictures.
Cmd+Enter (Ctrl+Enter on Windows and Linux) keeps the change and sends everything.

The page shows your text until Claude's change comes in, or until a reload once you've sent it. Removing the annotation, or cancelling it after
it's sent, brings back the old text. Text in a picture, a canvas, an SVG or a form field can't be typed
on, and neither can line breaks, so slice those and write a note.

#### After you send

Once sent, they share one bar in the tray, like "Processing 2 of 4". Press it to see each one, and to
cancel any that Claude hasn't started. A single note has a cross for that too. An `onNote` command has already run by then, so cancelling
doesn't take back an issue it filed.

#### Sending CSS from the inspector

Change values in your browser's Styles panel as usual. The pencil bumps and a badge counts the
changes. Press Send beside it, and Claude Code gets each selector with its old and new value and
the file it's in, and writes them to your code. Press the pencil or "Style changes" first to see the
list, leave some out or add a note. To slice while there's a badge, press Slice in the list or
Alt+Shift+S. Edits you haven't sent stay listed on their page through a reload, and come back to
the list if sending fails.

It doesn't see edits to `element.style`, or new rules added with the panel's + button.

### iOS apps

In the folder with your `.xcodeproj`:

```sh
npx @taglio/cli init
```

`init` adds the Taglio Swift package to your app target, starts it in your `App`'s `init()` behind
`#if DEBUG`, adds `.taglio/` to `.gitignore` and adds `/taglio` to the project's Claude Code.

Then:

1. Run the app from Xcode, in the simulator or on your iPhone, over the cable or Wi-Fi.
2. Open Claude Code in the project folder and type `/taglio`.
3. In the app, hold three fingers anywhere on the screen for a moment, or shake it. In the
   simulator, use Device > Shake.
   Drag round what you mean, or tap one element, write the note under the slice and press Send.

There's nothing to allow on the iPhone. The app never opens a network connection. It saves each
note in its own container, and `taglio watch` collects it through the same connection Xcode uses
to install the app. A release build gets an empty module. See [ios/README.md](ios/README.md).

## Without Claude Code

`npx taglio watch` connects the page to any terminal. In an Xcode project, which has no
`package.json` to install taglio into, use `npx @taglio/cli watch` and `npx @taglio/cli status`
instead. In a terminal you read, it prints each note with the paths to its details and picture. When another program reads its output, it prints one
line of JSON per note, and a line like `{"cancelled": "<id>", "note": "..."}` when one is cancelled in the page:

```json
{"id":"2026-10-22T19-43-44-465Z","note":"Make the heading magenta","url":"/","json":".taglio/2026-10-22T19-43-44-465Z.json","image":".taglio/2026-10-22T19-43-44-465Z.png"}
```

Mark a note's progress, which the tray in the page shows:

```sh
npx taglio status <id> processing
npx taglio status <id> done "Heading is magenta now"
npx taglio status <id> failed "Couldn't find that component"
```

## Your own command for each note

To send notes somewhere else, like a ticket tracker or a server of your team's, name a command as
`onNote` in `.taglio/config.json`:

```json
{ "onNote": "node scripts/send-note.js" }
```

`taglio watch` runs it in the project's root for each note. It gets the note's id and the paths of
its files in `TAGLIO_ID`, `TAGLIO_NOTE_JSON`, `TAGLIO_IMAGE` and `TAGLIO_SCREENSHOT`, never in the
command itself, so nothing typed in a note can change what runs. To show its progress in the
tray, the command runs `node "$TAGLIO_BIN" status <id> <state> [message]`. A note it leaves
without a status is handed to it again the next time `taglio watch` starts. Its output goes to
stderr, so the watch's own output stays lines of JSON.

[docs/recipes/linear.md](docs/recipes/linear.md) is one such command, which files each note as a
Linear issue.

## What a note holds

`.taglio/<id>.json` has the note, the page's URL and title, the window's size and settings (color
scheme, language), the slice's rectangle and up to 16 elements under the slice. Each element has
a selector (its tag, id and classes, and those of three ancestors), its text, and its font, color,
background, margin, padding and opacity. In a development build of React, Vue or Svelte it also
has the component that rendered it and the source file. The note lists errors and failed requests
from before the slice, and the git branch and commit the watch ran in. `.taglio/<id>.png` is the
slice at up to twice its size on screen, and `.taglio/<id>.screen.jpg` the whole window with the
slice outlined. [docs/note-format.md](docs/note-format.md) describes every field, for anything else
you'd like to read the notes with.

## Setting it up by hand

If `init` can't find a web app's entry, add this to the code that runs first in the browser, with
the port from `package.json`'s `taglio.port`:

```js
if (process.env.NODE_ENV === 'development') import('@taglio/cli').then(({ mount }) => mount({ port: 4519 }))
```

For a page you don't build, `taglio watch` also serves the overlay as a script:

```html
<script type="module" src="http://localhost:4519/overlay.js"></script>
```

## On your phone

A phone on the same Wi-Fi can open your dev server and send notes from there. It's off until you turn
it on, with `npx taglio watch --lan` or for every watch in `.taglio/config.json`:

```json
{ "lan": true }
```

1. Start your dev server so the phone can reach it. Vite needs `vite --host`. Next.js and Create React
   App listen on the Wi-Fi already. If the page is refused or half works there, list the address in
   Vite's `server.allowedHosts` or Next.js's `allowedDevOrigins`.
2. Open the app on the phone at the address the watch prints, like `http://my-mac.local`, with your dev
   server's port. The `.local` name stays the same when the Mac's IP address changes. Some Android
   phones don't know such names, so use the IP address there.
3. Tap Pair in the page and type the six digit code that your terminal or Claude Code shows.

A phone stays paired for 30 days at that address. If you open the page at another one, it pairs again.
`npx taglio devices` lists the paired devices, and `npx taglio devices remove <id>` or `remove all`
ends their access at once.

If macOS asks whether `node` may accept incoming connections, allow it. `mount()` finds the watch by
itself. A page that loads `overlay.js` with a script tag needs the same host in the tag as in the page's own
address, instead of `localhost`.

## Several projects at once

Each project gets its own port from its name, between 4520 and 4999, and `init` saves it in
`package.json`. The pencil's tooltip names the project it's connected to. To pick another port,
change `taglio.port` and the port in the `mount()` call.

## Security

A note becomes an instruction to Claude, so `taglio watch` listens on 127.0.0.1 unless you turn on `lan`, and there it takes notes
only from pages on localhost. Notes from any other website get a 403. To allow another address,
like a staging site, list it in `.taglio/config.json`:

```json
{ "origins": ["https://staging.example.com"] }
```

With `lan` on, it also listens on this computer's private Wi-Fi and wired addresses. It leaves out the VPNs and
virtual machines it knows by the name of their network interface:

- It drops connections from outside that network before reading anything.
- A device has to pair. The code works once, for 5 minutes, from the address that asked for it. Five
  wrong tries end a code, and ten in an hour keep that device from pairing.
- Each device gets a random 256-bit key, and `.taglio/devices.json` keeps only its SHA-256 hash.
- Only pages this computer serves, or those in `origins`, can use the key.

The traffic is plain HTTP, like the dev server's own page. Someone who can read or change traffic on
the network could copy a key and send notes with it, so use `lan` at home or at work and not on a
public Wi-Fi.

Notes from an iOS app come only from a simulator on this Mac, or from an iPhone that trusts this Mac
for development, through `xcrun devicectl`. The iOS app itself opens no network connection.

The `/taglio` command also tells Claude to ask in the chat before doing anything a note asks for
beyond changing the app, like deleting files, pushing or deploying.

## Limits

- modern-screenshot draws the picture from the page's HTML and CSS, so effects like backdrop blur
  can look slightly different from the screen. The element details are always exact.
- A page with a strict Content Security Policy may block the connection to localhost.

## Android

Not built yet. [docs/native.md](docs/native.md) has the plan and what's been tried.

## License

MIT
