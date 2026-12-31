# Live editing

Several people edit one drawing together by opening a web address. There is nothing to install and nothing to save:
every edit goes to the team's own server as it is made, and to everybody who has the project open.

How to set the server up is in **[deploy/README.md](../deploy/README.md)**. Without a server the application works alone,
exactly as before.

## Using it

The address opens on **Projects**. Everybody who can sign in sees all of them and can edit all of them.

- **New project** and **Import file** make one. A drawing saved as `.json` can be imported, and **Download a copy** gives one back.
- **Saved** in the top bar means that the edit is on the server's disk, not only sent. Beside it is who has the project open.
- **The pointers of the others** show over the drawing in Board and Schematic, in their colour and with their name, on the
  same spot of the drawing however you zoom or scroll. One goes away when it leaves the drawing, after 10 seconds without
  moving, and when the connection drops. A click on the round marks in the top bar lists who is here, with a switch that
  hides the pointers on your own screen.
- **Two people changing the same thing:** the first edit to arrive counts. The other person sees _Not applied_, with who changed
  what, and does it again if it is still needed.
- **Undo** takes back your own edits only, and only while nobody has built on them.
- **When the connection drops** editing pauses for that person. The drawing stays on the screen, and editing comes back by itself.
- **Earlier versions** lists the stretches of work. Any of them opens as a new project, without touching the current one.
- **Delete** moves a project to the Deleted list, from where anybody can bring it back.

It does not work offline, and there are no roles: whoever can open the address can edit.

A few things are different in a project: plugins from a file or an address cannot be loaded, because a plugin could act in
the name of whoever loads it. The built-in ones are there.

## How it works

A wire that silently ends up on the wrong pin is the worst thing that could happen here, worse than refusing an edit. That
decides everything below.

**A project is a numbered list of edits.** The server takes an edit only if it was made on the newest number, and never merges
anything. All browsers apply the same list in the same order, so they all have the same drawing.

**An edit is the exact difference between two drawings**, worked-out values such as net colours and counts included. Whoever
makes it works them out. Everybody else only puts the values in place: receiving never runs `normalize*` or `syncDerived`.

**A browser that was behind works its edit out again** on the newer drawing. It goes in only if it still means the same.
`src/collab/rebase.ts` has the rules, and `src/collab/audit.ts` looks at the result: every wire has to go where its author
saw it go, nothing may refer to something that is gone, and there may be no problem that neither side had alone. In doubt
the edit is dropped and its author is told.

**An edit is about what the person was looking at.** A menu, a dialog or a drag notes the number the drawing had when it was
opened (`store.hold`). If what it is about changed before the choice is made, the choice is not applied.

**Where somebody points is never saved.** `src/hosted/pointing.ts` says it in the coordinates of the drawing, the server
passes it on, and `src/hosted/pointers.ts` shows it over the drawing.

| Where                 | What                                                                                            |
| --------------------- | ----------------------------------------------------------------------------------------------- |
| `src/collab/types.ts` | The messages. Raise `PROTOCOL` with any change: a browser with another number has to load again |
| `src/collab/`         | Taking a drawing apart and putting it together, the rules, the browser's copy. No DOM           |
| `src/hosted/`         | The connection, the Projects page and what is shown around an open project                      |
| `src/core/store.ts`   | `SharedEdits`: with a project open, edits and undo go through it instead of the history         |
| `server/`             | Keeps the lists, checks who is asking, serves the app. Never reads anything into a drawing      |
| `deploy/`             | Installing, updating and backing up                                                             |

### What to keep in mind when changing the editor

- **Change the document only through the store**, as always. A change made elsewhere reaches nobody.
- **Never keep a row number, a column number or a name** across a wait, a frame or a menu without a hold. Somebody may have
  added a row above meanwhile. Keep the row itself (`string[]`): it stays the same object while it exists.
- **A window that only shows the drawing** has to redraw on the store's `doc` event, or it goes stale while it is open.
- **A new field of the document** needs nothing: it is stored under its own name. One that says where a wire goes, or that
  something else refers to, belongs in the rules too: `src/collab/refers.ts` lists what each field refers to.
