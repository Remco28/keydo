# Known bugs

Faults that are known and not yet fixed. Each says how it was found and how
sure we are. Remove an entry in the commit that fixes it.

## In Completed, `Enter` reopens the task while the help says it opens details

- **Rating:** medium.
- **What happens:** in the Completed view `Enter` does what `Space` does and
  reopens the selected task. The keyboard map lists `Enter` as "Open details"
  for every list. Reopening cannot be undone with `Z`.
- **Since:** before D-019; the keyboard map repeats the old help's wording.
- **How we know:** read in the code of both versions during the D-019 review.

## Keys that work but are not documented

- **Rating:** low.
- **What happens:** in the list, `Alt` with a letter acts as the plain letter
  (`Alt+C` clears a date, `Alt+T` moves to today). In details, `Shift+T` moves
  the task to tomorrow. Neither is in `docs/keyboard-model.md` or on screen.
- **Since:** before D-019.
- **How we know:** read in the code of both versions during the D-019 review.

## Two saves at once in one window can make the second fail

- **Rating:** medium.
- **What happens:** a save that starts while another save in the same window
  holds the order lock borrows that lock instead of taking its own. If the
  first save finishes first, the second is refused by the server and reports
  a failed save (edits to titles and notes are kept and retried).
- **Since:** before D-019.
- **How we know:** read in the code of both versions during the D-019 review
  (second round). Not reproduced.

## The selection bar counts a task that has left the list

- **Rating:** low.
- **What happens:** select two tasks, then complete one of them on its own
  (click its circle): it leaves the list, but the bar still says
  "2 selected". (`Space` now completes the whole selection, so it no longer
  leads here.)
- **Since:** before D-019.
- **How we know:** reproduced on both versions during the D-019 review.

## `Ctrl+Enter` in details can overwrite another tab's saved notes

- **Rating:** high.
- **What happens:** open the same task in two tabs (A and B). Save a new note
  in B. Before A refreshes, edit only the title in A and press `Ctrl+Enter`.
  `saveDescription()` queues both `content` and `description` from A's editor,
  so Todoist overwrites B's saved note with A's stale copy while reporting
  success.
- **Since:** before `569b03c` (cleanup baseline).
- **How we know:** read in `index.html` on both `569b03c` and `011d40c` during
  the cleanup review-loop (2026-12-14).

## Reloading after a failed note/title save discards edits described as "kept locally"

- **Rating:** medium.
- **What happens:** edit a title or note, press `Ctrl+Enter`, and let the write
  fail before it reaches Todoist. Keydo reports `"Todoist save failed · edits
  kept locally"`, but pending edits and retries live only in memory, so
  reloading the tab reverts to Todoist's last saved version.
- **Since:** before `569b03c`.
- **How we know:** read in `index.html` on both `569b03c` and `011d40c` during
  the cleanup review-loop (2026-12-14).

## Pressing `/` while in details leaves detail mode active during search

- **Rating:** medium.
- **What happens:** pressing `/` while the details pane has the keyboard focuses
  search without leaving details (`state.detailEditing` stays `true`). As a
  result, `Esc` returns focus to `#detail-pane` instead of clearing the search,
  and pressing `↑`/`↓`/`Enter` focuses a task row while list navigation and
  action keys remain blocked by detail mode.
- **Since:** before `569b03c`.
- **How we know:** read in `index.html` on both `569b03c` and `011d40c` during
  the cleanup review-loop (2026-12-14).

## In-app keyboard map ("In details") omits `Shift+Tab`

- **Rating:** low.
- **What happens:** `Tab` is listed on the list keyboard map (`?`) and
  `Shift+Tab` returns from details to the list, but the "In details" keyboard
  map (`KEY_MAP.detail` / `KEY_COMBOS.detail`) does not show `Shift+Tab`.
- **Since:** `569b03c` (Tab details entry commit).
- **How we know:** read in `index.html` during the cleanup review-loop
  (2026-12-14).

## `docs/architecture.md` understates what `localStorage` persists

- **Rating:** low.
- **What happens:** `docs/architecture.md` states browser storage holds only
  each view's sort and the last view, omitting theme (`keydo.theme.v1`), sound
  (`keydo.sound.v1`), and live-mode completed-today IDs (`keydo.doneToday.v1`).
- **Since:** before `569b03c`.
- **How we know:** read in `docs/architecture.md` and `index.html` during the
  cleanup review-loop (2026-12-14).

## `TaskImageAttachment` in `src/task-attachments.d.ts` omits optional `data`

- **Rating:** low.
- **What happens:** `index.html` passes `data: dataUrl` in attachment objects
  passed to `addTaskImageAttachment` and reads `image.data` in
  `attachmentSrcFor`, but `TaskImageAttachment` in `src/task-attachments.d.ts`
  does not declare `data?: string`.
- **Since:** before `569b03c`.
- **How we know:** read in `src/task-attachments.d.ts` and `index.html` during
  the cleanup review-loop (2026-12-14).
