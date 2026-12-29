# The note format

`taglio watch` saves each note in the project's `.taglio/` folder as three files:

- `<id>.json` has the note and everything taglio found about where it was made.
- `<id>.png` is the slice, at up to twice its size on screen.
- `<id>.screen.jpg` is the whole window, with the slice outlined in magenta.

The id is the time the note was made, like `2026-10-28T20-14-12-385Z`. A note from a web page has
four more characters after it, like `-k3f9`, so two tabs can't pick the same one. Anything can read these
files: Claude Code through `/taglio`, a script, or another tool. Report a note's progress back
with `taglio status <id> <state> [message]`, and the page's tray or the app's pill shows it.

This page describes format 1. The `format` field goes up when a field changes meaning or goes
away. New fields can appear in the same format, so a reader should ignore fields it doesn't know.

## Every note

| Field | What it holds |
| --- | --- |
| `format` | `1`. |
| `id` | The note's id, as in the file names. |
| `note` | What the person typed. |
| `origin` | Where the note came from: the page's origin, or `ios app on <device>`. |
| `device` | Only from a paired device on the Wi-Fi: what it is, like `iPhone`. |
| `destination` | Where the note is meant to end up: `claude` or `linear`. The app only states it; the watch is what acts on it, which is what keeps any API token off the phone. Absent on notes written before the field existed, and absent means `claude`. |
| `rect` | The slice, as `x`, `y`, `width` and `height` in CSS pixels or points from the window's top left. |
| `image` | The path of the slice's PNG, or null if taglio couldn't draw it. |
| `screenshot` | The path of the window's JPEG, or null. |
| `git` | The checkout the watch ran in when it saved the note, or null outside a git repository. `remote` is origin's URL with any user name or token left out, then `branch` (null when detached), `commit` and `changed`, the number of files with uncommitted changes. |
| `environment` | The settings that change how the app looks, listed for each platform below. |
| `elements` | The elements under the slice, described for each platform below. |

`git` describes the code on disk when the note arrived, which can differ from the code that was
running. An iOS app built before the last edit is one example.

## Notes from a web page

| Field | What it holds |
| --- | --- |
| `url` | The page's path and query. |
| `title` | The page's title. |
| `viewport` | The window's `width` and `height`, and `scrollX` and `scrollY`. |
| `environment` | `colorScheme` (`light` or `dark`, from the system), `reducedMotion`, `language`, `pixelRatio` and `browser`, the user agent. |
| `elements` | Up to 16 elements. First the topmost element at each point of a 7 by 7 grid across the slice, then the controls, images and elements with their own text that lie wholly inside it, smallest first. |
| `errors` | Up to 20 errors since the overlay started: uncaught errors, unhandled promise rejections and files that failed to load. Each has `kind` (`error`, `rejection` or `resource`), `message`, and where known `source` and `stack`, plus `secondsBefore`, the seconds before the slice. |
| `failedRequests` | Up to 20 requests since the page loaded that got a status of 400 or more, each with `url`, `status`, `type` (like `fetch` or `img`) and `secondsBefore`. Chrome, Edge and Firefox report these. Safari doesn't, and a request to another site shows no status unless that site allows it. |
| `styleChanges` | CSS changed in the browser's inspector, described below. Only in a note sent with the tray's Style changes button. Such a note has no slice: `rect`, `image` and `screenshot` are null and `elements` is empty. When nothing was typed, `note` is a line like `3 style changes from the inspector`. |
| `annotation` | Only when several annotations were sent together: `number`, as shown on the page, `of` how many. Each is a note of its own. |
| `textChange` | Only when the user typed new text on the page: the element's whole text `before` and `after`, with a line end for each `<br>`. `after` is empty when they removed it. `note` is then a fixed line and anything the user added, and never quotes the page. `elements` describes the page with the old text, and the pictures show the new one. |
| `captureError`, `screenshotError` | Why the slice's or the window's picture is missing, or null. |
| `captureLog` | Each drawing step with its time, to show where a slow picture spent it. |

URLs in `errors` and `failedRequests` leave out the query and the hash, which can hold tokens,
and leave out the origin when it's the page's own.

Each element has:

| Field | What it holds |
| --- | --- |
| `selector` | Its tag, id and first four classes, and the same for up to three ancestors, like `main > section.card > button.buy`. |
| `text` | Its own text, or failing that all the text inside it, up to 120 characters. |
| `component` | Present in a development build of React, Vue or Svelte. `names` has the component that rendered the element and up to three around it, innermost first. `file` is the source file, from the project's root. `line` is there for React 18 and older, Vue and Svelte. React 19 gives the file but not a reliable line. |
| `style` | The computed `font`, `color`, `background`, `margin`, `padding` and `opacity`. |

Each entry in `styleChanges` is one rule:

| Field | What it holds |
| --- | --- |
| `selector` | The rule's selector as it is now. |
| `renamedFrom` | The selector before, when that was edited. |
| `within` | The blocks round the rule, outermost first, like `["@media (max-width: 767px)"]`. |
| `file` | The stylesheet's source file from the project's root, where Vite or a webpack source map names it. Otherwise the stylesheet's path on the server, or null. |
| `changes` | Each changed `property` with its value `before` and `after`. `before` is null for one that was added, `after` for one that was removed or unticked. One side of a shorthand is listed by itself, like `border-top-color`, unless the browser folds it into the shorthand, like `padding: 4px 8px 8px`. |
| `onPage` | False when a reload has undone the edit on the page since. |

Edits to `element.style`, rules added with the inspector's + button and stylesheets from other
sites aren't included.

## Notes from an iOS app

| Field | What it holds |
| --- | --- |
| `platform` | `ios`. |
| `app` | `bundleId`, `name`, `version` and `build`. |
| `device` | `model`, `system` (like `iOS 27.0`), `scale`, and the window's `width` and `height` in points. |
| `screen` | The type of the view controller on top. |
| `navigation` | The view controllers from the window's root to the screen on top. Each has `type`, and where set `title`. A tab bar controller has `tab`, the selected tab from 0, and that tab's title. A controller shown over the one before it, as a sheet or full screen, has `presented: true`. |
| `environment` | `colorScheme`, `textSize` (`L` is the default, `AccessibilityXL` is one of the largest), `language`, `locale`, `layoutDirection`, `orientation`, `reduceMotion` and `boldText`. |
| `elements` | Up to 30 accessibility elements that overlap the slice, smallest first. |
| `views` | Up to 20 of the app's own views that overlap the slice, smallest first: UIView subclasses whose code is in the app, like `MyApp.ProductCell`, each with `type` and `frame`. A SwiftUI app usually has none, since its views aren't UIViews. |

Each element has `kind` (button, text, image, header, link, search field, adjustable, tab bar
or element), `label`, `value` and `identifier` where set, `type`, the class behind it, and
`frame`, as `[x, y, width, height]` in points.

## An example

A web note, shortened:

```json
{
  "format": 1,
  "id": "2026-10-28T20-14-12-385Z",
  "note": "Make the Buy button magenta",
  "origin": "http://localhost:5199",
  "url": "/",
  "title": "Shop",
  "viewport": { "width": 1725, "height": 997, "scrollX": 0, "scrollY": 40 },
  "environment": { "colorScheme": "dark", "reducedMotion": false, "language": "en-GB", "pixelRatio": 2, "browser": "Mozilla/5.0 ..." },
  "rect": { "x": 36, "y": 38, "width": 396, "height": 129 },
  "elements": [
    {
      "selector": "div#root > main > section.card > button.buy",
      "text": "Buy now",
      "component": { "names": ["Card", "App"], "file": "src/Card.jsx" },
      "style": { "font": "400 13.33px/normal Arial", "color": "rgb(0, 0, 0)", "background": "rgb(239, 239, 239)", "margin": "0px", "padding": "1px 6px", "opacity": "1" }
    }
  ],
  "errors": [{ "kind": "error", "message": "Uncaught Error: Price feed broke", "source": "/src/App.jsx:26:7", "secondsBefore": 16 }],
  "failedRequests": [{ "url": "/api/prices", "status": 502, "type": "fetch", "secondsBefore": 17 }],
  "git": { "remote": "https://github.com/example/shop.git", "branch": "main", "commit": "41ba73d2d3cdca9c1bf6e8ca6c18d794941b984e", "changed": 1 },
  "image": "/Users/you/shop/.taglio/2026-10-28T20-14-12-385Z.png",
  "screenshot": "/Users/you/shop/.taglio/2026-10-28T20-14-12-385Z.screen.jpg"
}
```

## Status files

`taglio status` writes `.taglio/<id>.status.json` as `{"state", "message", "at"}`. The state is
`processing`, `done` or `failed`, or `cancelled` when the person cancelled the note in the page's
tray before it was started. `taglio status` refuses a cancelled note and exits with 1. A note without a status file hasn't been handled, and the next
`taglio watch` hands it out again. When a note is cancelled, the watch prints a line like
`{"cancelled": "<id>", "note": "..."}`, which has no `id` or `json`.
