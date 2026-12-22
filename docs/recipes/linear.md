# Notes as Linear issues

[linear.mjs](linear.mjs) is an `onNote` command that files each note as an issue in a Linear
team. It's a recipe, not part of taglio: copy it into your project and change it, or run it from
`node_modules` as it is.

## What the issue holds

- **The title** is the note's first line, and the rest of the note starts the description.
- **The window's screenshot** with the slice outlined, and a link to the slice on its own.
- **Where:**
  - on the web, the page and window size;
  - on iOS, the app, the device and the screens from the root to the one on top;
  - on both, the settings, such as dark mode and text size, and the branch and commit.
- **Under the slice:**
  - the first eight elements, with their text;
  - on the web, the component and source file behind each element;
  - on iOS, each element's identifier, and the app's own view classes.
- **What went wrong before the slice:** errors and failed requests.
- **The full note as JSON**, linked at the end, for a person, a script or an agent to read
  later. It leaves out the paths on your machine and the drawing log.

Linear keeps the pictures and the JSON in its own storage. Only people in the workspace can open
them.

Once the issue exists, the tray in the page, or the pill in the app, shows "In Linear as ENG-142"
with its link. If filing fails, it shows why, and the note isn't filed again.

## Set it up

1. In Linear, make a personal API key under Settings, on your account's Security & access
   page. Each person uses their own, so the issue is filed as them.
2. On a Mac, keep the key in the keychain rather than in a file:

   ```sh
   security add-generic-password -s linear -a "$USER" -w
   ```

   Paste the key when asked. Elsewhere, export `LINEAR_API_KEY` in the shell that runs
   `taglio watch`.
3. Add the command to `.taglio/config.json`, which git ignores, with your team's key:

   ```json
   { "onNote": "LINEAR_TEAM=ENG LINEAR_LABEL=taglio node node_modules/@taglio/cli/docs/recipes/linear.mjs" }
   ```

   `LINEAR_LABEL` is optional. If the workspace or the team has a label by that name, the issue
   gets it. For an Xcode project with no `node_modules`, copy `linear.mjs` into the repo and
   give its path instead.
4. Run `npx taglio watch` and make a note.

To see an issue before filing anything, add `LINEAR_DRY_RUN=1`. The watch's output then shows
the title and description, and Linear isn't contacted.

## Before the team uses it

The screenshot and the elements' text are whatever was on screen, so a note can carry customer
data or a signed-in person's details into Linear. Slice test data where you can.
