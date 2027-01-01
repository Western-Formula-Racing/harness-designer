# Harness Designer

Editor for automotive wiring harness formboard drawings: double-line bundles, connectors, cavity tables,
consistency checks and wire lists.

[![CI](https://github.com/0xDevDav/harness-designer/actions/workflows/ci.yml/badge.svg)](https://github.com/0xDevDav/harness-designer/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**[Live demo](https://0xdevdav.github.io/harness-designer/)** · [Italiano](README.it.md)

A static site: no backend, no account, no sign-up, nothing leaving the browser. Your drawing lives on your
own computer and is archived as a `.json` file you own.

![The sheet and the schematic side by side, showing a four-cylinder engine harness](docs/images/overview.png)

_The sample drawing that ships with it, in both views: the sheet on the left, the schematic on the right.
It is the engine harness of a 1.4 petrol four-cylinder: battery and main fuse, fuse box, alternator, an ECU
on two connectors, four injectors and four coils, the sensors, two mated pairs and the run through the
bulkhead to the cluster. Twenty-four pin-outs, seventy-odd wires, and not one problem in the check. A wire
picked in one view lights up in the other: here the cabin feed, from the fuse box to the bulkhead, with
every branch it runs through lit along the harness._

## What it does

| Feature                     | Description                                                                                                                                                                                                                               |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Formboard drawing**       | Double-line bundles, junction boots, termination symbols, inline labels for fuses, conduit and tape                                                                                                                                       |
| **Square or free layout**   | Branches held horizontal and vertical with the corner forming itself, or drawn freehand, with bend points wherever the harness turns                                                                                                      |
| **To scale**                | Turn it on and every branch is drawn as long as its length says. Change a length and the drawing follows                                                                                                                                  |
| **Wires inside the bundle** | Select a branch or a connector and the wires running through it are drawn from the cavity tables, each on its own lane, in its own colour                                                                                                 |
| **Wire colours**            | Multi-colour wires marked the way they really are: the first colour is the ground, the rest are bands across it, leaning as if wound round it                                                                                             |
| **Schematic view**          | The same harness read as circuits: one box per connector, one line per connection. On its own, or beside the sheet, where what you pick in one view lights up in the other                                                                |
| **Nets**                    | Give a net a name and a colour once, and every pin on it takes that colour. Connect a whole net in one press, and light it up in both views                                                                                               |
| **Modules**                 | Draw the ECU or any other box the harness plugs into, say which net each pin needs, and see at once which pins are wired wrong                                                                                                            |
| **Cables**                  | Twisted pairs, shielded and multi-core cables: cut as one piece, with where the shield is grounded                                                                                                                                        |
| **Cavity tables**           | Pin-outs edited straight on the sheet, tied to their connector                                                                                                                                                                            |
| **Housings**                | A housing table; a cavity table picks its housing, and the counts keep themselves                                                                                                                                                         |
| **Automatic linking**       | Fill in a destination and the matching cavity at the far end fills itself, colour and section included                                                                                                                                    |
| **Joints**                  | Two connectors mated: the wire ends there and another begins, so the colour may change and the checks allow it                                                                                                                            |
| **Consistency check**       | Mismatched cross-references, missing cavities, one-way links and disagreeing wire properties, each clickable                                                                                                                              |
| **Two-ends rule**           | The same colour across three or more connectors is flagged as the wiring mistake it is. Exempt: wires on a net, the wires of a colour that meet at one splice, black as ground, and the colours the drawing leaves out in the Check panel |
| **Wire list**               | Generated from the tables, mirrored pairs collapsed, with cut lengths, exportable as CSV                                                                                                                                                  |
| **Bilingual**               | Italian and English, switchable at runtime, colour names included                                                                                                                                                                         |
| **Plugins**                 | Commands, validation rules, exporters, connector symbols and colour names, without recompiling                                                                                                                                            |
| **Command palette**         | `Ctrl+K` for every action and its shortcut                                                                                                                                                                                                |
| **Light and dark**          | The sheet stays light in both, because that is what gets printed                                                                                                                                                                          |
| **Touch ready**             | Pinch, drag and an offcanvas menu on tablets and phones                                                                                                                                                                                   |
| **Single file**             | One HTML file that opens on a double click, with no server at all                                                                                                                                                                         |

## Quick start

**Without a terminal:** install [Node](https://nodejs.org) once, then double-click `start-mac.command` on a Mac or `start-windows.bat` on
Windows. It installs what is missing, starts the app and opens the browser. Close its window to stop.

Node 22.12 or newer, and only to build: what comes out is static.

```bash
git clone https://github.com/0xDevDav/harness-designer.git
cd harness-designer
npm install
npm run dev        # http://localhost:5173
```

| Command                    | What it does                                    |
| -------------------------- | ----------------------------------------------- |
| `npm run dev`              | Development server with hot reload              |
| `npm run build`            | Type check, then the static site in `dist/`     |
| `npm run build:standalone` | One self-contained `dist-standalone/index.html` |
| `npm test`                 | Vitest over the core                            |
| `npm run typecheck`        | `tsc --noEmit`                                  |
| `npm run lint`             | ESLint                                          |

There are no runtime dependencies: the program ships as plain files and installs over FTP.

## How it works

**Select and move is always on.** Click to select, drag to move nodes, tables and labels; drag empty space
to pan, wheel to zoom. The same gestures work with fingers. Two mated connectors move together; hold _Shift_
to drag only one of them. A pin table moves by its title, headings or picture background, because dragging a wire in it moves the wire.

| Action                     | How                                                                   |
| -------------------------- | --------------------------------------------------------------------- |
| Draw a branch              | Right-click empty space → _Start a branch here_, or press `B`         |
| Edit anything              | Double-click it on the sheet                                          |
| Add an inline label        | Right-click a branch → _Add inline label here_                        |
| Fill a pin-out             | Double-click a cell, `Tab` to the next one                            |
| Move a wire to another pin | Drag its row, or its pin in the picture, onto the pin it should be on |
| Pick a wire colour         | Double-click the colour cell: IEC 60757 and DIN 47002 palette         |
| Copy and paste             | `Ctrl+C`, then `Ctrl+V` puts an identical one at the pointer          |
| Choose several             | `Ctrl+click`, then right-click for what applies to the group          |
| Undo                       | `Ctrl+Z`, and every change is one step                                |

There is **no sidebar**: properties are edited where they are drawn, and everything else lives in the
right-click menu.

### Moving a wire to another pin

Drag a row of a pin table onto another row, or a pin of the picture onto another pin. It works on the sheet, in the
schematic and in the table view.

- On an empty pin nothing else moves. On a pin in use, the wires make room by one, up to the first empty pin. Net, colour, size, **To**, **PIN**, notes and
  anything else in the row go with it, and the connectors at the other end are told the new pin.
- On a mated connector the other half moves the same way, since pin 3 of one is pin 3 of the other. If it lacks one of
  the pins it stays as it is.
- Before you let go, a list by the pointer shows every wire that will move, on both halves, with its old and new pin.
- `Esc` lets go without moving anything, and `Ctrl+Z` puts it back.
- To move a table drag its title, and to move a box in the schematic drag its name.

### Automatic tracking

Tracking fills in the other end of a wire as you write one. Right-click a pin table to turn it off for that table, which
the two-ends check then skips too. A note stays on the table while it is off, and is left out of prints and exports.

### Table view

Pick **Tables** in the view drop-down to write a harness as one long sheet of tables, before laying it out. Every
connector is there with its number, its name, its pins and its picture, one under the other.

- **+ Add connector** at the end makes the next one. Type its name, then press **Pick connector type** for its pins and
  picture.
- It is the same drawing as the sheet, so a change in one is in the other. A connector added here waits on the sheet,
  under the drawing, to be moved into place and joined with branches.
- Click a cell and move with the arrows or `Tab`. Start typing, press `Enter` or double-click to edit, and `Delete` to
  empty it. On **Net** and **To** what you type goes in the search box of the list.
- Double-click a name to rename the connector everywhere it is written. Right-click for rows, columns and deleting it.
- The numbers follow the order of the list, so deleting a connector moves the ones after it up by one.
- `+` and `-` change the size of the text, and `F` puts it back.

### Keeping your drawings

Save them in the `saves` folder. The first **Save** asks for a name, and from then on every change goes to that same
file by itself, also after the page is reloaded or the browser closed.

- **Chrome and Edge** can save to any folder. After reopening the page the browser may ask once more for permission.
- **Safari and Firefox** save in the `saves` folder, as long as the app is run with `npm run dev` or `npm run preview`.
  On a published site they can only download a copy.

Git ignores everything in it, so pulling a new version never touches them. They are
only on your computer, so keep a copy somewhere else.

### Editing together

With a small server of your own, such as a Raspberry Pi, a team can open the same drawing at a web address and edit it at the
same time, with nothing to install. How it behaves: **[docs/LIVE.md](docs/LIVE.md)**. How to set it up:
**[deploy/README.md](deploy/README.md)**.

### The destination of a wire

When a pin has a net and no wire, **To** and **PIN** show in grey where it probably goes: the free pin on the same net, or
the splice that net already has. Press the **✓** to connect it, at both ends, or the **✓** with a number in the title of the
table to take them all. When several places fit it says how many, and pressing it opens the list. A dash under **To** means
that no wire is wanted, and nothing is suggested. A pin number already written under **PIN** is kept: only that pin is
suggested, or nothing. A suggestion is not part of the drawing: it is not in the wire list, the
check or an export until it is taken.

To choose for yourself, double-click the **To** cell and pick the connector, then the pin.

- If the wire is on a net, the connectors and splices already on that net come first, and among them the ones that
  would be suggested: a pin with a dash comes after those that are waiting for a wire. A splice comes before the pins, and those joined to this connector by branches before the rest. Then come the other connectors it is joined to by branches, and then the rest of the drawing. Each says
  how many of its pins are free. A splice or a ring has no pins, so picking it is enough.
- **Search** in the box at the top, or press `/` first. `Enter` takes the highlighted one. Or press a letter to go to the
  first connector that starts with it, and again for the next. Pins are found by number or by net. The lists of nets, of
  cables and of connectors to link a table to work the same way.
- If the wire is on a net, the free pins on the same net come first. A pin that already has a wire is greyed out and says
  where it goes.
- Both ends are written at once. Picking another place moves the wire, and **No wire** takes it out of both tables.
- A wire that goes to a splice shows the pins on the other side of it: **To** `S1 → ECU`, **PIN** `18`. What is in grey is worked
  out and follows the wiring.
- To start a pin again, right-click its row and pick **Clear pin**. Its wire goes at both ends, and everything in the
  row but the pin number. With two wires in the pin it reads **Clear wire to …**, and only that wire goes.
- Double-click **PIN** to change only the pin. **Type it…** lets you write in the cell instead.

Written either way, both understood:

```
To = "C3.3"                a single column
To = "C3"  +  PIN = "3"    split across two
```

Fill one end in and the other fills itself. If the target cavity already points somewhere else the
conflict is reported and nothing is overwritten: silently losing a link is worse than not creating one.

### Connector types and their pin-out

The **Type** line of a cavity table says which connector it is. The type gives the table its pins, with the names
the maker uses.

1. Double-click the **Type** line and pick the connector. Type a few words to find it: `dtm 4 plug`, `hdp 24-47 pins`.
2. Press the arrow at the end of the line to see the connector in the table.
3. Click a pin to find its row and light its net, or a row to find its pin.

- The picture is always the **wire side**, the side the wires go in, as you see it when you crimp and insert them.
  It says so under the picture, in prints and exports too.
- A pin is filled with the colour of its wire. An empty one is a dashed hole, with a coloured ring when it is waiting
  for a wire of that colour; a ring in a filled pin is the tracer. Two wires in one pin take half each. Point at a pin
  to read its net and where its wire goes.
- Changing the type keeps the pins both connectors have. If a pin in use would go, you are asked first. If the new
  connector has other names for all of them, such as `RED` and `BLK` for 1 and 2, you are offered to rename them,
  wires included, by wire colour for the Powerpole and in order for the rest: check the list before you accept.
- A connector with a type always has all of its pins, used or not: rows cannot be added, deleted or renumbered, and a CSV
  that names other pins is not imported. Wires still move from pin to pin. For a connector of your own, choose no type.
- Opening the picture moves aside a table it would cover, and closing it puts that table back.
- **Check** reports pins the connector does not have and mated halves that do not plug together, such as a key A into
  a key B.
- A table from before there were types has no Type line: right-click it and pick _Connector type…_.
- The picture is part of the drawing: it is saved, exported and printed when it is open.

**To see only the connector**, press the small connector button in the table's title. The rows go away and the picture
stays, and pointing at a pin tells what it is and where it goes: `24V → ECU`. Press the button again to get the
table back.

- The name is the pin's net, or its Function or Signal cell when it has no net. A wire that goes through a splice is
  followed to the connectors on the other side.
- Where it goes is the connector's name on the drawing, so name them `ECU` or `LINPOT` to read that.
- A red edge means a row has an error. Prints and exports show only the picture too, without the pin-out.

| Connector           | Types                                                                                                                            |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| TE Superseal 1.0    | 26 (3-1437290-7) and 34 (4-1437290-0), the two that plug into the header 6437288-3                                               |
| Molex Micro-Fit 3.0 | Two rows, 2 to 24 (43025), and one row, 2 to 12 (43645), with their male halves 43020 and 43640. The headers are 43045 and 43650 |
| Molex Ultra-Fit     | Two rows, 4 to 16 (172258), and one row, 2 to 8 (172256), with their male halves 216945 and 202569                               |
| Molex CMC           | 48, black (64320-3311 and 64320-1311, the one the Cascadia CM200DZ inverter takes) and brown (64320-1319 and 64320-3319)         |
| Deutsch DTM         | 2, 3, 4, 6, 8 and 12, plug and receptacle; 8 and 12 with keys A to D                                                             |
| Deutsch HDP20       | The 19 arrangements of the catalogue, shells 18 and 24, 6 to 47 cavities, with sockets or with pins                              |
| M12                 | 5, A-coded, female and male                                                                                                      |
| D-sub               | DB9, female and male                                                                                                             |
| Anderson Powerpole  | 2, red and black, whose cavities are `RED` and `BLK`. The two can be joined either way round, so go by the colour                |

Types are data in `src/core/connectortypes.ts`: another connector is another entry there.

### Collapsing pin tables

Press the **–** at the end of a pin table's title and it folds into a name tag under its connector. Click the tag to
open it again.

- The tag moves with the connector, and the table opens in the same place beside it. If something is there by then, it
  opens at the nearest free place.
- Right-click empty space to **collapse or open every pin table** at once.
- A collapsed table is still in the schematic, the wire list and the check. A red edge on its tag means one of its rows
  has an error.
- Prints and exports show what is on screen: open the tables whose pins should be on paper.

### Nets

A net is a set of pins that are one electrical point: `24V`, `GND`, `CAN_H`. The list belongs to the drawing,
with whatever names and colours you give it.

1. Press `N` or **Nets** in the bar, type a name and press **Add**. Click the swatch to pick its colour. The
   first net also adds a **Net** column to every cavity table.
2. Double-click a cell in the **Net** column and pick the net. The wire takes the net's colour, and so does
   everything the pin is already wired to, through splices and mated connectors.
   - **Search**: type in the box at the top of the list, or press `/` first. The last search is still there on the next
     pin, selected: Backspace clears it, and typing starts another. `Enter` takes the highlighted net.
   - **Jump to a letter**: with the list in hand, press a letter to go to the first net that starts with it, and again for
     the next. `Tab` goes from the search box to the list and back.
   - The **Nets** panel has a search box over its cards too, which also keeps the last search.
3. Choose how the net is joined and press **Connect**. Only the missing wires are added.

| Joined as          | What Connect makes                                                                                                          |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| **Splice**         | One wire for two pins. For three or more, a splice at the best junction, and every wire cut there                           |
| **Separate wires** | One wire to each pin from the connector you choose, for example a fuse box. Its pin you pick is used first, then its others |
| **Daisy chain**    | Each connector wired to the next, in the order you set. For a CAN bus see [splices](#splices-in-a-wire-or-a-can-bus)        |

- **Highlight a net**: click its name in a cavity table, one of its wires in the schematic, or **Highlight** in
  the panel. Everything else dims. A dashed line is a wire still missing. `Esc` or a click on empty space puts
  it out. The highlight is never exported or printed.
- **Change one wire's colour**: pick another colour as usual. A turned corner marks it as different from its
  net, and the check lists it. _Use the net colour_ in the right-click menu puts it back.
- **Two wires in one pin** (daisy chain, separate wires) are two rows with the same cavity number. Right-click a pin that
  has a wire → **Add double crimp…** and pick where the second one goes: the row is made for you, on the same net, and the
  first wire stays as it is.
  **Remove wire to …**, in the same menu, takes out the wire it names and its row, and leaves the other. On a pin of the
  connector picture the menu lists both wires.
- **Rewire…** takes the net's wires out and makes them again, for example after changing how it is joined. A colour
  you changed by hand stays with its pin, unless the pin loses a second wire. If a wire
  would be lost for good, or a pin has one that goes somewhere else, nothing changes and the message names the pins.
- **A drawing that already has a Net column** is left as it is until you ask: open **Nets** and press _Use these
  nets_. Importing a CSV with a Net column does it for you.
- **Check** reports nets wired together, nets not fully connected, and colours that differ.
- **Where a new splice goes**: at the junction that needs the least wire. If there is none, the longest branch is
  divided in half and so is its length: correct both if the splice goes elsewhere. The short branch that shows
  the splice is `0 mm`, because the splice sits in the bundle. The place and the lengths, before and after, are shown
  first, and nothing changes until you accept.

### Splices in a wire or a CAN bus

To branch off a wire, or to add a node to a CAN bus, cut into it where the splice should be:

1. Right-click a branch of the bundle → **Add splice…** for a wire, or **Add CAN splice…** for a bus. The second is there where
   an H and an L wire run together, known by their net or function: `CAN_H` and `CAN_L`, `CAN1_H`, `CAN High`.
2. Pick the net, when more than one runs through the branch. Two wires of one net are two entries.
3. Say how far along the splice is, or keep the distance of your click. This only places it on the drawing.
4. Say what it connects to: a connector, or a new name to make one, its pin, or its H and L pins, and the length of the stub.
   You can add more connectors, or leave it all empty and connect the splice later.

- **Lengths**: a stub you type is the length of that wire, and goes into its **Length** column. Type the length of each of the
  two pieces in the pin tables: the distance gives them none. A connector that is on a branch already has no stub to type.
- The splice has a table, folded away beside it, with a row for each wire: in `1`, or in `H` and `L` for a bus, which are cut
  together. A wire from one splice to the next is `S1.1 → S2.1` or `S1.H → S2.H`. One undo takes it all back.
- **Connect more** to it: right-click the splice → **Connect to a connector…**.
- **A cable is cut when all its wires are**: `CAN1` stops at the splice, and what goes on and what goes to the node are `CAN1-2`
  and `CAN1-3`, of the same kind. A grounded shield is carried through the splice. Splice one wire of several and the cable
  stays whole.
- **Delete** the splice and the wire or the bus is joined again, with what else was on it disconnected. The joined wire is as
  long as its two pieces when both are known. Otherwise a length typed for one is cleared, and a message says so. If only one
  piece was in a cable, the whole wire is in that cable. With more than one connector added to it, all its wires are disconnected.
- **Connect** and **Rewire…** leave a net with such a splice alone, since they would bring all of it to one point.
- **Suggested wires** on the net of a CAN splice go only to a free place in one, never from one node to another.
- What is on `H` and `L` of a CAN splice cannot be dragged from one to the other.
- Check does not look at how long the branches to the nodes of a bus are, nor for the resistor at each end of the trunk.

**See the whole bus.** Right-click a CAN splice, a connector on the bus or a branch it runs through → **View CAN bus…**. It is
also under **View bus** on the net's card in **Nets**, and in the command palette.

- The window shows the trunk from end to end, with every splice and the nodes that hang from it, the length and cable of each
  piece, and a list of the wires pin by pin. It is a diagram and not to scale.
- The trunk length and the longest stub are at the top, from the lengths typed in the pin tables. A piece with no length says
  so, and loose H and L of different lengths are each shown.
- In red: a missing H or L wire, a bus in separate parts or closed in a ring, and pins on the net that are not wired to it.
- Click a splice or a connector to go to it on the sheet. With more than one bus, pick which one at the top.
- The first two rows of `H` in a splice are taken as the trunk, and the others as branches.

### Mated connectors

Two connectors that plug into each other, such as a bulkhead or the plug of a sensor.

- **Right-click a connector → Add mate** makes the other half: plugged into it, with the same pins on the same nets, and
  of the type that goes into it when that is known (a DTM 12 plug gets a DTM 12 receptacle). It is called `BSPD_MATE`
  until you rename it. Wires, cables and notes are not copied, since they belong to the other side.
- **Mate with…** picks one that is already on the drawing, those of the right type first. Or `Ctrl+click` the two and
  right-click → **Mate the two connectors**. They stay where they are, with an arrow between them until you bring them
  together.
- **Every pin has to be on the same net on both halves.** Where it is not, the yellow mark of the modules is on the mate:
  click it to see each pin with the net on either side, and to go to its row. **Check** lists the same pins as errors.
- A pin with no net takes the one across from it by itself. Two different nets are never changed: which one is right is
  for you to say.
- The same entries are in the table view, and **Unmate** takes the two apart.

### Modules

A module is a box the harness plugs into: an ECU, a display, an inverter. It says what each of its pins takes, and the connector you plug into it is checked against that.

1. **Insert → Module**, give it a name and press **Add connector** for each harness connector that plugs into it. One
   that is not in the list is **Another connector…**, with any number of pins.
2. Say what each pin takes, or press **Paste pin list** and paste it from Excel: pin and type or net, with the board net between them if you have it. A net the drawing does not have is never made up: it goes in **Board net**.
   - **Any net of a type** (`GROUND`, `SIGNAL`…) is what most pins want. A pin like this may be left unused.
   - **Only this net** is for a pin where it matters which, such as `BSPD_OK`. That one has to be wired.
3. Drag a harness connector onto its socket and let go. It plugs in, and moves with the module from then on.
4. `R` turns the selected module a quarter clockwise, with what is plugged into it.

**From Altium**, drop the board's netlist in the module's window instead (Design → Netlist For Project → Protel):

- Tick the parts that are connectors of the harness. A header the app knows, such as TE 6437288-3, makes its harness
  connectors by itself, 34 pins and 26. For another it asks what plugs in, once for each part number.
- **Board pin** is the pin of the board each harness pin is on. Check it once against the real connector: a netlist does
  not say how a connector is numbered, and changing it brings the right net along.
- What a pin takes is offered from the board's name for it, `GROUND` for `GND`, `PWR_SW` for `HSD1` and `5V_SIGNAL` for `5VIO1`, for you to confirm one by one or all together.
- Choosing a type for one pin offers it to the pins like it on that connector: pick `5V_SIGNAL` for `AIN1`, and every other `AIN` not confirmed yet suggests it.
- Drop a newer netlist to see every pin that changed. What a pin takes follows the board's net; where its pins are for different nets, a changed one is left to be set again.
- Where the board joins pins together, a wire on one of them is enough.
- The file is read in the browser and sent nowhere.

**Net types** are `PWR_24V`, `PWR_5V`, `PWR_SW`, `GROUND`, `SIGNAL`, `5V_SIGNAL` and `SAFETY_LOOP`. Every net has one: it
comes from the name where the name says it (`APPS_GND`, `HORN_24V_SW`), and is picked otherwise, when the net is made or
later on its card in **Nets**. A net with no type is not checked by type, and both the module and **Check** say so:
**Check** lists every such net, used or not, and a click opens it in **Nets**. `SIGNAL` and `5V_SIGNAL` are not
the same: a net of one on a pin for the other is an error, either way round. CAN nets are `SIGNAL` too, so a CAN pin takes the net itself, `CAN_H` or `CAN_L`.

- **A yellow mark on the connector** means a pin is on another net or type than the module needs, or is not wired. Click it to see
  which, and **Go to pin** for its row, which has the same mark. The mark goes as soon as either side is put right. It is
  never exported or printed, and **Check** lists the same problems.
- **Unplug** by dragging the connector away, or from its right-click menu. Only a connector of the right type goes in; one
  whose type has not been picked goes into any.
- **Fill connector from module** puts the module's nets on the harness pins that have none. It never changes a pin that
  has one: that is a difference for you to settle.
- **Save to my modules** keeps the module in this browser, and Insert → Module then offers it in every drawing.
- With **To scale** on, the branch of a plugged connector is not drawn to scale: the connector is where the module is.

### Project config

One file with the setup of a project, to start every harness of the same car from the same lists.

- **File → Save project config** asks for a name, such as `WFR27_HARNESS_CONFIG`, and what goes in: the nets with their
  colour, size and type, the wire defaults and unit, the cables, and each module with its pins.
- No connectors, wiring or layout are in it.
- **File → Import project config** adds it to the open drawing. Where the drawing already says something else, it lists
  what differs and asks which to keep. Nothing is removed, and one undo takes back all but the modules, which are kept in the browser.
- It also reads the setup straight out of another harness file.

### Defaults

**Defaults** in the bar sets the wire size and wire colour of the drawing. They are saved in its file.

- Every pin **in use**, one with a net or a wire, gets them at once, in every table. Unused pins stay empty, since every
  wire in a table is counted.
- **A net can have its own size**: type it on the net's card in **Nets**, for example 14 AWG for `24V`. It is used instead of
  the drawing's.
- Changing a default changes the pins that were using it. A cell you wrote something else in stays, and a size that is
  not its net's has a turned corner.
- To keep a cell empty, type a dash.

### Twisted pairs and shielded cables

A cable is a group of wires bought and cut as one piece. Connect the wires first, then:

1. Press **Cables** in the bar, type a name such as `CAN1`, choose the kind and press **Add**.
2. Add its wires from the list in the panel. You can also right-click a wire in the schematic and pick _Put in a
   cable…_, or double-click its **Cable** cell.
3. For a shielded cable, tick the end where the shield is grounded and write what the drain goes to: a pin, a
   splice or `shell`. Grounding one end is the usual choice; both ends give a warning.

- A cable runs between **two** connectors. On a CAN daisy chain every leg is its own cable: `CAN1` from the ECU to the
  dash, `CAN2` from the dash to the pump. A splice that cuts all its wires is an end too. One in a single wire of it is not.
- The **schematic** marks both ends of a cable: a solid ring is a shield, a dashed ring has none, and a cross is a
  twist. TP is a twisted pair, TSP a twisted shielded pair, SH shielded, MC multi-core.
- The **wire list** shows a cable as one numbered line with one cut length, and its wires under it (`5a`, `5b`) with
  no length of their own, so nobody cuts them as loose wires. For a shielded cable the line also says what to do with
  the shield at each end.
- **Check** reports wires that go to different places, the wrong number of wires, and shields grounded at neither end
  or at both.
- **Rewiring a net** takes its wires out of their cables, since they may no longer run between the same connectors. Put
  them back afterwards.
- The cut length is the one typed for any of its wires. If they have different ones, the cable has none. It adds nothing for
  the twist or for stripping back the shield.

### Wire lengths

A pin table has a **Length (mm)** column. Type the length a wire is cut to, at either end, and the other end gets it too.
A bare number is millimetres; `1.2 m`, `97 cm` and `38 in` work as well. Write thousands without a separator: `1200`. In
millimetres `1,200` and `1.200` can be read two ways, so the wire gets no length and Check says so.

- To a **splice** it is the length of that piece, from the pin to the splice. Each wire at a splice has its own.
- It is the only length used in the wire list, CSV, Excel workbook, cables and CAN bus window. A wire without one, or with
  text such as `TBD`, has no length there. Typing one moves nothing on the drawing.
- The **lengths of the branches** are for the drawing and its scale. For now no wire is cut to them.
- **Check** warns when the two ends disagree, when the wires of one cable do, and about text that is no length. A wire whose
  ends disagree has no length in the lists. It also warns about a length typed for a wire that goes through mated connectors:
  that is two wires, so the length is not used, and each side needs a wire of its own. What is typed on one side is not copied
  to the other.
- Editing another cell or **Realign links between tables** never settles two ends that disagree: type the length at either one.
  Typing another pin or cavity for such a wire clears both.
- The length is **cleared** when the wire goes to another connector, is disconnected, is cut by a splice or joined to another
  pin through one, or when its pin table is linked to another connector. A message says so when you re-point a wire, rewire its
  net, link its table or replace text. Moving it to another pin of the same connector keeps it. Find and replace follows the same rule, and a
  pasted connector has no lengths. Deleting a splice put into a wire or a CAN bus adds the two pieces up when both are known.
- **Importing a CSV** keeps the lengths in it, and clears the one at the other end of each wire it sends elsewhere or leaves out.
  Deleting or renaming the cavity, To or PIN column clears the lengths that are no longer sure. A message says so. Without its
  Length column a table has no say, and the length at the other end counts.
- **Deleting** a connector or a table clears the lengths that are no longer sure because of it, and deleting a splice those
  measured to it. A message says so when the wire is still there.
- A **wire list on the sheet** keeps the lengths it was inserted with. Check warns when they are no longer the ones the wires
  are cut to: insert the wire list again to update it.

**Drawings with lengths in Notes.** They move to Length by themselves the first time the drawing is opened, once, and a
message says how many. These stay in Notes and are counted in the message, to be entered by hand:

- those of wires to a splice, which were the whole run
- those where the two ends disagree, in Notes or in Length
- those that are not clearly the length of one wire, such as `~990`, `1,200`, a number under 10, a row with no cavity, a wire
  across a mated pair or a connector with the same name as another

Opening moves tables aside for the new column and says how many still lie on something. The file itself is written only at the
first edit or save. A drawing with none in Notes gets the column from **Insert → Length column in every cavity table**.

### Excel workbook

**File → Excel workbook** exports the whole harness as one `.xlsx` file:

- **Diagram**: the title block and a picture of the drawing with every pin table open, whichever are open on the sheet.
- **Connectors**: every connector with its type, part number, pins used and what it goes to. Click a name to go to its sheet.
- **All pin tables**: every connector on one sheet, one under the other, with its picture beside it.
- **Wire list**, and **Splices**, with the wires that meet at each.
- **A sheet for each connector**, with its picture from the wire side and its pin table, wire colours included.

The lengths are in millimetres, in the place of the wire size, with the size last. They are the ones under
[Wire lengths](#wire-lengths). The pin tables, the picture and the wire list give a wire the same length, to a tenth of a
millimetre. A blank one is not known, or its two ends disagree. Text such as `TBD` stays in the pin table.

The workbook is a copy: changing it changes nothing in the drawing.

### Drawing to scale

**To scale** in the bar draws every branch as long as its length says. The first time, it picks a scale that keeps
the drawing about its size. In the Scale panel, set how many millimetres one square of the grid stands for.

- **Type a length** and the branch resizes. It keeps its direction, and everything past it moves along, tables included.
- **Drag a node** and its branch swings without stretching. The larger part of the drawing stays where it is.
- **(NTS)**, not to scale, marks a branch with no length, one too short to be seen, or one in a loop whose lengths
  do not close. The check reports loops too.
- A **scale bar** is drawn on the sheet, and in exports and prints. Print still fits the drawing to one page, so
  measure against the bar and not at 1:1.
- Lengths and cut lengths are never changed by the scale. If a table ends up on top of the bundle, drag
  it clear. _Separate overlapping objects_ in the right-click menu only moves tables off each other.

## Plugins

A plugin is an ES module exporting an object with `activate(api)`. No build step: write it, install it, it
runs.

```js
export default {
  id: "acme.example",
  name: "Example",
  version: "1.0.0",
  activate(api) {
    api.i18n.add("en", { "plugin.acme.example.hello": "Say hello" });
    api.commands.register({
      id: "acme.example.hello",
      titleKey: "plugin.acme.example.hello",
      run: () => api.ui.toast("Hello!"),
    });
  },
};
```

Two examples ship under `public/plugins/`: branch length totals grouped by covering, and a round DIN
connector symbol with the DIN 47002 colour codes.

> **Note.** Plugins run with the same permissions as the page. External ones are only imported over
> `https:`. See [SECURITY.md](SECURITY.md).

Full API: **[docs/PLUGINS.md](docs/PLUGINS.md)**

Community plugins, and a template to start from: **[harness-designer-plugins](https://github.com/0xDevDav/harness-designer-plugins)**

## Deploy

Upload the contents of `dist/` to any web host. `base: "./"` means it works from the domain root or from a
subfolder, with no configuration.

For the single-file build, `dist-standalone/index.html` is the whole program: hand it over on a USB stick
and it opens with a double click.

Step by step: **[docs/DEPLOY.md](docs/DEPLOY.md)**

## Project structure

```
harness-designer/
├── src/
│   ├── main.ts           # startup: services, context, listeners
│   ├── app/context.ts    # the service contracts, read this first
│   ├── core/             # pure logic, no DOM: this is what the tests cover
│   ├── render/           # SVG drawing
│   ├── ui/               # interface: bar, menus, panels, in-place editing
│   ├── io/               # storage, files, exporters
│   ├── plugins/          # public API and host
│   ├── collab/           # live editing: the edits and the rules
│   ├── hosted/           # live editing: connection and screens
│   └── i18n/             # dictionaries
├── public/plugins/       # example plugins, loaded at runtime
├── server/               # live editing: the server, optional
├── deploy/               # live editing: installing the server
├── tests/                # Vitest over the core
└── docs/                 # architecture, deploy, plugin API
```

Design notes and the reasoning behind the decisions: **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**

## Licence

MIT: see **[LICENSE](LICENSE)**.

To contribute: **[CONTRIBUTING.md](CONTRIBUTING.md)**.

## Credits

Interface icons from [Bootstrap Icons](https://icons.getbootstrap.com/) (MIT). The paths are embedded in
the code: nothing is fetched from the network, so it works offline and as a single file.
