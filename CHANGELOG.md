# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[semantic versioning](https://semver.org/).

## [Unreleased]

### Added

- **Editing together.** A team that runs the new server, on a Raspberry Pi for example, opens a web address, picks a project and
  edits it at the same time as others, with nothing to install or to save. An edit that would not mean the same any more, because
  somebody else was faster, is not applied and says so: a wire never ends up on another pin silently. Editing pauses for whoever
  loses the connection. The pointers of the others show over the drawing, with their names, and can be hidden. Earlier versions
  open as a copy, and deleted projects can be brought back. The server is optional, and without it nothing changes. See
  [docs/LIVE.md](docs/LIVE.md).
- **A splice in any wire.** Right-click a branch → _Add splice…_, pick the net, how far along it goes and what it connects to,
  or connect it later. _Add CAN splice…_ uses the same window and takes the place of _Splice into the CAN bus here…_. The distance
  only places the splice. A stub length typed there is the length of that wire. Splicing one wire of a cable leaves the cable
  whole. Deleting the splice joins the wire again, and Connect leaves a net with such a splice alone. An older version of the
  application takes such a splice for an ordinary connector, so a team should move to this one together.
- **Wire lengths.** Pin tables have a _Length (mm)_ column, kept in step at both ends of the wire. It is what the wire list,
  CSV, Excel workbook, cables and CAN bus window use. Check warns where the two ends differ, and about a length typed for a wire
  through mated connectors, which is not used. The length of a wire to a splice is that of the piece as far as the splice, and it
  is cleared when the wire goes to another connector, is taken out or is cut by a splice, on every way of doing it. A CSV, a
  relinked table and a column that no longer says where the wires go clear it at the other end too. Where the two ends disagree,
  typing another pin for the wire clears both lengths: only typing a length settles it. A pasted connector has none. Deleting a
  CAN splice adds up the lengths of the two pieces, or says that they were cleared.
- **Thousands are written without a separator.** `1,200` typed in millimetres as the length of a wire counts as no length, since
  it can be read two ways. The workbook gives every wire length in millimetres, to the tenth, the same in the picture, the pin
  tables and the wire list.
- **Wires are no longer cut to the sum of their branches**, for now. A wire with no length typed has none in the lists. The
  lengths of the branches stay in the drawing, for its dimensions and scale.
- **Lengths kept in Notes move to the new column**, once, as a drawing is first opened. Those of wires to a splice stay in Notes,
  since they were the whole run and not the piece, and so do those whose two ends disagree and those that are not clearly the
  length of one wire. A message counts them all. The Excel workbook no longer takes Notes as the length. An older version of the
  application leaves the length on a wire that is re-pointed, so a team should move to this one together.
- **Tables made wider keep off the branches** where there is room, and for Length the message counts those that could not.
- **The sample has wire lengths**, at both ends of every wire, and its tables no longer lie on branches.
- **Add mate** gives the other half a Length column even when the first connector has none. The lengths are not copied.
- **Plugins:** `lengthMm` is the typed cut length and `branchMm` the sum of the branches. `load` says which lengths were moved out
  of Notes. The text key `book.length` is now `table.head.wireLength`.
- **Check says when a wire list on the sheet is out of date**: when its lengths are not the ones the wires are cut to now, as in
  one inserted by an earlier version with the sums of the branches. Insert the wire list again to update it.
- **Deleting a CAN splice says when the bus was cut**, where the trunk could not be joined again. It keeps the cable of the trunk,
  whichever side of the splice it was on.
- **A wire dragged onto a splice or a pin that its other end already has a wire to is refused.** The two became one without a word.
- **View a whole CAN bus.** Right-click a CAN splice, a connector on the bus or a branch it runs through, or press _View bus_ in
  Nets, to see the trunk with all its splices and nodes in one window, with lengths, cables and every wire pin by pin. What is
  missing or not joined is in red, and a click on a splice or connector goes to it on the sheet.
- **See where a new splice goes before it is made.** Connect, Rewire and a wire joined through a splice in the schematic show
  the junction or the branch it goes in, with the length of a split branch and of its two pieces, marked as an estimate or as unknown.
- **A pin table with automatic tracking off says so**, in words, on the sheet, on its folded tag and in the table view:
  what is off, and how to turn it back on. The menu of a folded connector has the entry too. It is not printed or exported.
- **Wire side** stands out under every picture of a connector, on the sheet, in the table view and on paper, and is never
  cut short in a narrow table.
- **Suggested wires.** A pin with a net and no wire shows in grey under **To** and **PIN** the pin or splice on the same net,
  and one click on its tick connects both ends. The button in the title takes all those of the connector. A dash under **To** and a pin number already
  written are kept. The list under **To** puts first what is suggested.
- **Add double crimp.** Right-click a pin that has a wire, on the sheet or in the table view, and pick where a second wire
  goes. It gets a row of its own on the same pin and net, and the first wire is left as it is.
- **Check lists every net with no type**, with or without modules, one warning each. A type can be picked as the net is
  made, and _Make them all SIGNAL_ now names the nets and asks first.
- **Drag a wire to another pin.** In the sheet, the schematic and the table view, a row of a connector or a pin of its
  picture can be dragged onto another pin. On an empty pin nothing else moves; on one in use the wires make room, up to the first empty pin. Everything in the row goes along, and the other ends
  and a mated connector follow. Tables are now moved by their title, and schematic boxes by their name.
- **See what a pin drag will move.** While a wire is over another pin, a list by the pointer shows each wire that would
  move, with its old and new pin, on the connector and on the one plugged into it. It says so when the mate lacks a pin
  and will not follow.
- **Start by double-click.** `start-mac.command` on a Mac and `start-windows.bat` on Windows install what is missing, start the app and
  open the browser.
- **Project config.** File → Save project config writes the nets, wire defaults, cables and modules of a drawing to a file
  of their own, with no wiring, and Import reads it into another.
- **Modules.** Insert → Module puts a box the harness plugs into, such as an ECU, on the sheet, as wide as its connectors.
  Double-click it to say what it is and which net each pin needs. A harness connector dragged onto it plugs in and is
  checked pin by pin: a yellow mark on the connector says when a pin is on another net or not wired. Modules can be kept
  for other drawings. `R` turns a module.
- **Net types.** Every net has a type, such as `GROUND` or `SIGNAL`, taken from its name or set in the Nets panel. A pin of a
  module takes any net of a type, or one net where it matters which. A type
  chosen for one pin is offered to the pins like it on the same connector.
  `SIGNAL` and `5V_SIGNAL` are not the same: one on a pin for the other is an error.
- **Altium netlists.** A module reads the Protel netlist of its board: which net is on each pin of its connectors, and for
  a header it knows, which harness connectors go into it. A newer netlist shows which pins moved.
- **Find a net in the list.** The list of nets on a pin has a search box, which keeps the last search for the next pin.
  A letter pressed in the list goes to the first net that starts with it. The Nets panel can be searched too.
- **Mates are checked, and made in one step.** Right-click a connector → **Add mate** makes its other half, plugged in and
  with the same pins on the same nets. **Mate with…** joins it to one already drawn. A pin on two different nets gets the
  yellow mark and is an error in the check.
- **Table view.** **Tables** in the view drop-down shows every connector as a numbered table with its picture, one under
  the other, to write a harness like a spreadsheet before laying it out. It is the same drawing as the sheet and the
  schematic, and connectors added there wait on the sheet to be placed.
- **Search where a wire goes.** The lists of connectors and pins under **To** and **PIN** have a search box and go to a
  letter, as the list of nets does, and so do the lists of cables and of connectors to link a table to. When the wire is on
  a net, the connectors and splices on that net come first.
- **Excel workbook.** File → Excel workbook exports the whole harness: the diagram, the list of connectors, the wire
  list, the splices, and a sheet for each connector with its picture and pin table.
- **Connector types.** The Type line of a cavity table says which connector it is, and gives the table its pins with
  the names the maker uses: TE Superseal 1.0, Molex Micro-Fit 3.0, Ultra-Fit and CMC, Deutsch DTM and HDP20, M12, DB9 and Anderson
  Powerpole. If changing it would take away pins in use, it asks first.
- **Collapse a pin table** into a name tag under its connector, with the line at the end of its title. Clicking the
  tag opens it beside the connector, wherever that has moved to. All of them at once from the right-click menu.
- **Defaults fill every table.** The default size and colour go to every pin with a net
  or a wire, in every table, as soon as they are set. Changing one changes the pins that were using it.
- **A net can have its own wire size**, used instead of the drawing's. A pin in another size is marked with a turned
  corner and reported by the check.
- **Connector picture.** An arrow on the Type line shows the connector in its table, from the wire side, each pin in
  the colour of its wire. Clicking a pin finds its row and lights its net; clicking a row finds its pin.
- Nets are listed in alphabetical order, in the panel and in the list to pick from.
- **Save keeps to one file.** The file a drawing belongs to is remembered when the page is loaded again, and Safari and
  Firefox save in place too, in the `saves` folder, when the app is run from the project.
- **Splices say where the wire ends up**: To and PIN read `S1 → ECU` and `18`, and so does the connector picture.
- **Remove wire to …** and **Clear wire to …**, in the right-click menu of a pin with two wires, take out the wire they name
  and leave the other. On a pin of the connector picture both wires are listed.
- **Clear pin**, in the right-click menu of a pin table, empties a row and takes its wire out at both ends. Deleting a splice
  takes its wires out of the tables too.
- **Pick where a wire goes.** The To and PIN cells open a list: the connectors this one is joined to, then their pins,
  with the free ones on the same net first. Both ends of the wire are written together.
- **Show only the connector.** A button in the title of a pin table hides its rows and leaves the picture. Pointing at a
  pin tells its net and the connector it goes to, through any splice: `24V → ECU`.
- Find looks in the Type lines too.
- The check reports pins a connector does not have, and mated halves that do not plug together, keys included.
- **Nets.** A drawing keeps a list of nets, each with a name and a colour of its own choosing (`N`, or Nets in
  the bar). A pin is put on one from the Net column of its cavity table, and its wire takes the net's colour,
  along with everything it is wired to. Changing a net's name or colour changes it everywhere.
- **Connect a net.** The missing wires are made in one step: at a splice, as separate wires from one pin, or as
  a daisy chain. Rewire makes them all again, after asking, and changes nothing if a wire would be lost.
- **Net highlight.** A whole net is lit in both views from its name in a table, one of its wires in the
  schematic, or the panel, with a dashed line where a wire is missing.
- **Colours that differ from the net** are marked with a turned corner, and one click puts the net's back.
- **Two wires in one cavity**, written as two rows, are read as two wires: the check no longer reports a wrong
  cross-reference, moving, colouring or deleting one leaves the other alone, and a wire can be dropped on the free row.
- The check reports nets wired together, nets not fully wired, and colours that are not the net's.
- The wire list and its CSV have a Net column at the end when any wire is on a net.
- **Cables.** Twisted pairs, twisted shielded pairs, shielded and multi-core cables group wires that are cut as one
  piece, from the panel, the schematic or the Cable column. The schematic marks both ends, with the twist, the
  shield and where it is grounded. The wire list has the cable as one line with its wires under it. The check
  reports cables that cannot be made and shields grounded at neither end or at both.
- **To scale.** Branches are drawn as long as their lengths say, at a scale kept with the drawing. Typing a length
  resizes the branch, dragging a node swings it, and a scale bar goes with exports and prints. Branches that
  cannot be drawn to scale are marked (NTS), and the check reports loops whose lengths do not close.

### Changed

- **A connector with a type keeps all of its pins.** Rows are no longer added, deleted or renumbered there, and a CSV that
  names other cavities is refused. Older drawings open as they are. Connectors with no type are edited as before.
- **Mated connectors are dragged together**, with the scale on or off. Hold Shift to drag only one of them.
- **Two-ends rule**: wires on a net are left out of it, since a net may go to any number of connectors.
- **Wire type is gone** from new cavity tables, Defaults and the Insert menu. Opening a drawing takes the column out
  where it is empty; one with something in it stays, as text.
- **Termination is gone** from cavity tables, Defaults and the Insert menu, and new drawings have no termination table.
  Opening a drawing takes them out; a column with contacts picked by hand stays.
- A connector with several cavities is no longer drawn as one of its contacts when a termination is picked.
- New cavity tables have a Net column and a Type line, and making a connector asks for its type instead of its housing.
- The search in the lists to pick from finds words in any order, best match first.
- The branch of a splice may be `0 mm` long: a splice sits in the bundle, and cut lengths end where it joins.
- Print fits a tall drawing on one page as it did a wide one, and long connector names are no longer cut off at the
  edge of a print or an export.

### Fixed

- **A cable spliced twice gets its own name back** when the splices are deleted, in any order.
- **Suggested wires no longer join two nodes of a CAN bus past its splice.** On a net with a CAN splice, only a free place
  in a splice is suggested.
- **`H` and `L` of a CAN splice can no longer be swapped by dragging one onto the other**, which put wires on the wrong line.
- **Moving a wire that only one end has written** no longer replaces another wire in the pin that stays: it is refused, and the
  message names the pin that is taken.
- **Clearing one of two rows that hold the same wire** no longer takes it out of the other row and the far end.
- **A wire to a cavity the connector type does not have** no longer adds that cavity to the connector.
- **Labels on a branch can be undone and are saved.** Typing in one is one undo step, and Esc puts the old text back.
- **Deleting a row frees the other end of its wire**, which went on naming a pin that was gone. On a pin with two wires only the wire of that row goes.
- **Wires to a splice are left alone.** Linking another wire to the pin no longer writes over them, a pin wired to two
  splices is no longer an error, and a colour goes to the right wire of the two.
- **An older drawing is no longer written over a newer file** when the browser storage is full, an Open fails, or another
  drawing is opened while the page is still finding the last one. An autosave that cannot be read is kept, and Open asks
  first when the drawing is in no file.
- **Connector names follow one rule** wherever they are typed: no spaces or dots, and no two alike.
- **Wire lists.** A wire in a cable says so on every sheet of the workbook, and splice sheets show computed lengths.
- **Plugins** that are turned off while loading stay off, and give back a built-in symbol, command or rule they replaced.

## [1.4.0]

### Changed

- **Splices in the two-ends rule.** The wires of one colour that all reach the
  same splice are one circuit, however many there are, and the check no longer
  reports them. The colour coming back in a wire that does not reach that
  splice is still an error: the message names the splice and the connectors
  off it, and only their rows are highlighted. Giving each wire after a splice
  its own tracer, as the sample does, is still possible and no longer needed.

### Added

- **Colours left out of the check.** Under the Check report, the drawing can
  list colours the two-ends rule leaves out, the way it leaves out black as
  ground: for example the red of +12 V. It goes by colour, so every wire of that
  colour is left out, and a tracer makes another colour. Add one with _Add
  colour…_, or with _Leave … out of the check_ on the error itself; click a
  colour to take it off. The list is saved with the drawing and is undoable.

## [1.3.0]

### Added

- **Black wires show in the dark theme.** A wire that is black or nearly so gets
  a light edge, in the schematic and on the sheet, and no other colour is
  touched. Export and print are unchanged.
- **Find and replace** (`Ctrl+F`, `Ctrl+H`) over the tables, connector names,
  branch lengths, labels and title block. Matches are marked on the sheet,
  match case and whole-cell options are offered, and Replace all is a single
  undo step. Renaming a connector through it carries the new name into its table
  and every reference to it.
  Two tables never end up with one name: a title that would copy another, or
  that stops starting with the name of its connector, is left as it was, on the
  sheet as well as in Replace. The check reports both in drawings that already
  have them. Previous and Next are the arrows beside the Find field, and the
  panel is called Find until Replace is opened.
- **Dragging wires in the schematic.** Drag the end of a wire onto another
  cavity, or another connector, to move it there; drag from a free cavity onto
  another to make a wire. The cavity under the pointer is outlined, in red when
  it already has a wire, written on either side. The cavity tables at both ends are rewritten as if
  typed, the colour and size go with the wire, and it is one undo step. When
  the two cavities describe the wire differently (another colour or size), a
  window asks whose details it takes, or offers to join them through a new
  splice so that each keeps its own; Cancel leaves everything as it was.
- **Delete wire**: right-click a wire in the schematic, or pick it and press
  Delete. Both cavities let go of it and nothing else changes: the colour,
  size, function and notes stay in the row, so putting a wire back finds them
  there. One undo step.
- **Right-click menus in the schematic**: the background offers _Zoom to fit_,
  and a connector or a splice offers _Delete connector_ or _Delete splice_.
  Deleting disconnects the wires that went to it, deletes its table (a splice has
  none, and the question does not say so) and takes it off the sheet, after
  asking, as one undo step.
- **Wires can start from a splice** (or any connector with no cavities) in the
  schematic: hover it and drag from the dot on either side onto a cavity.
- **Right click a wire in the schematic** to change its colour, with the same
  standard colour picker the sheet uses. The colour is written into the cavity
  tables at both ends of the wire.
- **Wire size unit**, **mm²** or **AWG**, as a button in the bar. Choosing the
  other one converts every size in the drawing, as one undo step, to the nearest
  standard size of the new scale, and heads the Section column of every table
  (and the wire list) with the unit. Text that is not a size is left as typed.
  The unit is saved with the drawing. Editing a Section cell opens the list of
  standard sizes for the unit, each with its equivalent in the other, and
  _Other size…_ for anything not on it. A size picked there, or carried to the
  other end of the wire, is written the way that table writes its sizes: bare
  under a heading that names the unit, _1.5 mm²_ or _16 AWG_ under a plain
  _Section_. The wire list and its CSV follow the same rule for their own
  Section column, whatever the cavity tables the sizes come from are headed:
  bare under _mm²_ or _AWG_, with the unit under a plain _Section_, and a size
  in the other unit keeps its unit. A wire whose one end leaves the size,
  colour or function empty takes the other end's in the list. A size typed
  with a decimal comma (_1,5_) comes out with a point there, in a default size
  written into a new wire, in a size carried to the other end and in the
  check's _sections disagree_ warning and the question asked when a wire is
  dropped, which name both sizes with their unit; the warning does not fire
  when they differ only by the separator, nor for a dash, and it also compares
  a wire only one end of which names the other. The cell itself keeps what
  was typed. The scales do not line up, so a conversion rounds to the nearest standard size and going to AWG and back can
  land on a neighbouring size; when any size would change, a window lists each
  one, with how much thinner or thicker the wire becomes and in how many places,
  and asks before anything is written. Only the cavity tables and the wire list
  are touched, a table whose heading names a unit (AWG, mm²) is read in that unit,
  and a drawing whose bare sizes are really gauges (an 18 or a 22 under a plain
  _Section_) is asked whether to just label them; a table whose heading names
  the other unit is still converted then, and the window still lists it.
  Choosing the unit the drawing is already in does nothing.
- **Objects no longer lie on top of each other.** Drop a table or a connector on
  the sheet, or a box in the schematic, on top of another and it goes to the
  nearest free place instead, a little way off and on the grid, as part of the
  same undo step. A table added from _Insert_ or a right-click menu goes to the
  nearest free place in the same way. _Separate overlapping objects_ (in the
  command palette and the sheet's background menu) clears up drawings that
  already have objects on top of each other: tables give way to connectors, and only a box somebody placed by
  hand moves in the schematic. It works on the views on screen only, and a drop
  whose nearest free place is more than 240 units away stays where it was put,
  with a message, rather than jumping across a long table. A table added keeps
  off the branches too and is never left on top of anything: a tall one, such
  as the wire list, goes to the nearest free place however far it is, with a
  message, and the view moves to it.
- **Autosave to the file.** Where the browser can keep a link to a file (Chrome,
  Edge), Open and Save link the drawing to the real file on disk and every edit
  is written to it a moment after it is made, so nothing is lost by forgetting
  to save or by closing the server. The bar names the file edits go to, or says
  "No file" when they only reach the browser's own storage. New and Sample
  unlink the file first, so they can never overwrite it. Browsers without the
  API keep the download-based Save, and do not show the file name or Reload.
  A Save that fails says so, in the language of the app, and writes go one at a
  time, in order. The checks of the file wait their turn behind them, and a change
  another program makes just after a write is not taken for the write's own.
- **Reload**, next to Save: reads the file again from disk, as one undo step
  and without moving the view. The file is checked every two seconds and when
  the window gets focus back; when something else has changed it, Reload turns
  amber and autosave pauses rather than overwrite those changes. Save asks
  before overwriting a file changed from outside. Undoing a Reload does not
  write the drawing it replaced back over the file: autosave pauses instead,
  and stays paused even if an edit follows at once. Reload or Open lets it go
  at once.
- **Save as…** (`Ctrl+Shift+S`).
- **Housing and termination tables**, from the _Insert_ menu and given to every
  new drawing. A housing is the plastic a connector is built on, with its
  number of cavities, part number, maker, series, plug or receptacle and
  description; a termination is the contact crimped on a wire. Each has a
  quantity and a _Where Used_ column that are worked out from the cavity tables
  after every edit and cannot be typed over. A new drawing starts with the
  multi-pin and DIN housings and the ring, faston, pin, socket and free-end terminations.
- A cavity table takes **one housing**, picked from the housing table, and each
  of its rows **one termination**, picked from the termination table (the new
  _Termination_ column; _Add termination column_ gives it to an older table).
  When the one needed is not in the list, _+ New_ asks for it on the spot and
  picks it. A connector is drawn with the symbol of its housing, or, with none,
  of the first termination it names.
- Giving a cavity table a housing makes it as long as the housing has cavities
  (the _# of Cavities_ column; blank means it is not checked): a short table grows,
  numbering the new rows on, and a long one loses only the empty rows at its
  end, never one with anything written in it.
- The consistency check flags a cavity table with more rows than its housing has
  cavities (an error) or fewer (a warning), and one that uses pins and sockets in
  the same housing.
- A cavity table left behind when its connector is turned into a splice says
  so: its title turns red with a warning mark on the sheet and in the schematic,
  and the check reports it as an error, since its wires go nowhere. The table
  remembers the connector's name for this (`spliced` in the file). A cavity table
  that never had a connector stays a warning, as it was. The
  mark goes when a connector answers to the table again.
- Files with the new tables open in an older version, which reads the housing
  and termination tables as ordinary tables, and drops what it does not know
  when it saves: the tables stop being housings and terminations, and the
  `housing`, `symbols` and `spliced` fields are lost. The text in the cells is
  kept. The file format version is unchanged.
- Deleting a housing or a termination that is in use says how many connectors
  or cavities it will be taken from, and which, before it does it.
- A symbol can say what it stands for in the two tables with `role`
  (`"housing"` or `"termination"`); the round DIN symbol of the bundled plugin
  is a housing.
- **Wire type** (GPT, GXL, HDT, SXL, TWP, TXL) is picked from a list under the
  cell, with _Other type…_ and _Clear type_, and, like colour and size, is
  brought into step at the far end of the wire. Cavity tables have a _Wire type_
  column, and _Insert → Wire type column in every cavity table_ adds it to
  existing drawings; a table the wider one now lies on is pushed to the right
  just far enough to clear it, so the layout stays as it was. What still lies on
  a connector gives way only as far as 100 units; past that the table stays where
  it is and the message names it, since the free place the search finds may lie
  on the bundle. Only a column headed _Wire type_ (or _Tipo filo_) counts: a
  column called just _Type_ is left alone, since older sheets use it for something
  else. The check warns when the two ends of a wire declare different wire types,
  as it does for colour and section.
- **Defaults** in the bar: wire size, wire type and wire colour. A wire starts
  from them when it is made, by connecting it in the schematic or by typing a
  destination into an empty cell, and only then: a wire that is already there,
  or one that is moved, keeps the cells it has, empty ones included. Two
  cavities joined through a new splice are two new wires and each starts from
  them, except a wire that was moved there. They fill
  only what neither end of the wire says anything about, so the two ends never
  disagree, are saved with the drawing, and the size follows a change of unit
  (the window that warns about rounding lists it on a line of its own). The
  size is written the way the table writes its sizes: the bare number under a
  heading that names the unit, _1.5 mm²_ or _16 AWG_ under a plain _Section_.
  The check and the question when a wire is dropped read the two ends' sizes
  in the unit of each column, so _1.5_ and _1.5 mm²_ are one size.

### Changed

- The right-click menu at the end of a branch offers three things: a **plain
  junction** (no name), a **splice** (named, no cavity table) and a
  **connector**, whose name comes from the cavity table it is given, picked from
  those that belong to nothing yet or started new. How a connector is drawn
  follows from its housing and terminations; the list of symbols stays, under
  _Drawn as_, for a drawing that has neither table and for a connector whose
  table names neither, so a ring or faston end can still be made.
- The round-connector example plugin no longer adds its own menu entry.
- Splitting a branch, with _Split branch here_ or for the junction a new splice
  needs, no longer leaves the whole length on the first piece. The junction is
  put where it is easy to draw, not where it is on the harness, so both pieces
  are left without a length and a message gives the one the branch had, to be
  written again on each.

## [1.2.0]

### Added

- A second way of reading the same harness: the **schematic**. Every connector
  becomes a box of its cavities, carrying the full title its cavity table has on
  the sheet, and every wire in the list becomes a line from one cavity to
  another in the colour it is really made of. Nothing is stored twice: it is
  the cavity tables read a second way, so it cannot drift out of step with them.
- A view selector in the bar, and `V` to go round the three: the sheet on its
  own, the schematic on its own, or the two side by side. What is picked in one
  lights up in the other: a connector shows its box and its wires, a branch
  shows every wire that runs through it, and a wire picked in the schematic
  lights the whole road it takes across the harness, branch by branch. That last
  one is the question nobody could answer before without two sheets of paper and
  a finger on each.
- The schematic arranges itself: connectors are put in columns by how far along
  the wiring they are from the busiest one, and each column is ordered so the
  wires cross as little as possible and arrive level. Wires run square, take the
  clear lane between the boxes rather than straight through whatever stands in
  the way, and are never drawn on top of each other. Two grounds onto the same
  ring terminal are two lines with daylight between them, not one line that
  happens to be two. A box can be dragged where it suits, and **moving one box
  moves only that box**: the arrangement is worked out with it still in the
  reckoning, so nothing else shifts to fill the space it left. Where it was put
  is saved with the drawing, undone like any other edit, and found again on
  opening. «Put the schematic boxes back» drops the lot and returns to the
  automatic arrangement.

- A splice and a ring terminal are drawn in the schematic as what they are: the
  wires reach the middle of the box and join on a bar that carries straight
  through to the other side, so nine grounds spliced together read as one point
  rather than as nine lines stopping at an edge. Each side fans on its own and
  each fan is centred, so a splice fed by eight wires and leaving by one has the
  eight arriving on the middle of one face and the one leaving the middle of the
  other. The box is as tall as its fan needs to be.
- A mated pair carries the same double arrow the sheet uses, with the two halves
  set side by side and level so the pairing is plain, and the colour changing
  across it is plain with it.
- Wires in the schematic turn on a wide radius instead of a square corner, and
  leave a connector far enough out to have the room to do it.

### Changed

- **A new sample drawing**, in place of the towbar kit: the engine harness of a
  four-cylinder petrol car, in English. Battery, main fuse and body ground, fuse
  and relay box, alternator, an ECU on two connectors, four injectors, four
  coil-on-plug coils, crank, cam, manifold, coolant, oxygen and knock sensors,
  three splices, two mated pairs (the bulkhead and a flying pair for the sensor
  sub-harness) and the run through to the cluster and the diagnostic socket.
  Twenty-four pin-outs and seventy-odd wires, each cavity table beside the
  connector it belongs to, and not one problem in its own check: every wire is
  declared once and both ends are written from that, so the two can never
  disagree. Both the sheet and the schematic are laid out by hand rather than
  left to the automatic arrangement: an example is worth the trouble of being
  arranged.
- Making the window narrower, or switching between one view and two, keeps what
  was in the middle of a view in the middle of it. A view still exactly as the
  last fit left it is fitted again instead, so a drawing nobody has panned
  arrives whole rather than half off the edge.

### Fixed

- A cavity wired to a ring terminal or a splice counts as wired when the two
  halves of a mated pair are compared. It names no cavity at the far end,
  because a ring has none to name, and it was being read as a dead cavity: half
  the grounds of a harness made the joint look as if it had holes in it.

## [1.1.6]

### Added

- Copy and paste: `Ctrl+C` takes whatever is selected, `Ctrl+V` puts an
  identical one down with its corner exactly where the pointer is. The
  right-click menu offers the same, and pastes at the point that was clicked.
  References inside the copy follow the copies: two connectors copied together
  stay mated, a branch keeps its ends, a cavity table copied with its connector
  goes on belonging to it. References out of it are dropped, so a copy
  never lays claim to what the original owns. A copied connector is given a free
  name. The title block is not copied: there is one to a sheet.
- Inline labels take any colour, not only the six presets, and the menu marks
  the one already in use.

### Changed

- A bundle of banded wires draws in a fortieth of the time. The marks are worked
  out from the geometry rather than measured against a live document, all the
  marks of one colour go into a single shape, and nothing is drawn outside the
  window or smaller than the pixels it would be drawn on. A trunk carrying
  seventy banded wires went from 14.7 s a frame to 40 ms.

## [1.1.5]

### Added

- Wires of two or more colours are marked the way they really are: the first
  colour is the ground the wire is made of, the rest are bands across it
  repeated along its length, leaning as if wound round it. A wire of three or
  four colours used to be drawn exactly like a wire of two.

## [1.1.4]

### Fixed

- Each half of a circuit running through a joint is drawn in the colour its own
  end declares. The wire list keeps one colour per wire, which is right until a
  joint makes it two wires, and the whole point of a joint is that the colour
  is allowed to change there.

## [1.1.3]

### Added

- A connector can be pointed by hand: selecting one offers the four directions,
  and the symbol, its name and the cable leaving it all follow.

### Changed

- An automatic corner forms at the midpoint between the two ends it joins,
  instead of hard against one of them.
- A selected branch is lit with a single stroke: no paler halo around it and no
  dots at the ends.
- The name of a mated connector lifts clear of the joint, which shares its axis.

## [1.1.2]

### Added

- A circuit can be routed through a joint. Two mated connectors carry it on, but
  what the tables describe is then two wires and not one: they may be different
  colours and different sections, the checks allow it, and no single cut length
  is offered where there is none.
- The joint is drawn the way it plugs in: the arrow leaves along the connector's
  own axis and curves into the other.

## [1.1.1]

### Added

- A message when a newer version is ready, with a Reload button, instead of
  waiting for every tab to be closed.

### Fixed

- The service worker's version is stamped in at build time, and the build fails
  if the line it writes to has gone. Releasing with a stale cache name left
  1.1.0 unreachable for anyone who had already opened the program.

## [1.1.0]

### Added

- The wires inside the bundle, drawn for whatever is selected: routed from the
  cavity tables, each on its own lane, ordered by where it is going so a fan-out
  does not cross itself.
- Cut lengths summed along each wire's route, and wires whose two ends no chain
  of branches joins reported as unbuildable.
- Branches turn corners: bend points where the harness turns, and a whole
  drawing that can be squared off with the corners forming themselves.
- Two connectors can be mated into a joint, and nodes gathered with `Ctrl` can
  be merged into one.
- Plugins can register whole languages, not only their own strings.

### Fixed

- Routing reads every spelling of a destination a real drawing uses, not only
  `C3.7`.
- The plugin panel explains why a GitHub `raw` URL cannot be installed.

## [1.0.0]

First release.

### Added

- Formboard drawing: double-line bundles, junction boots, termination symbols
  (plug, ring, faston, pin, splice) and inline labels for fuses, conduit, sleeve
  and tape.
- Cavity tables edited straight on the sheet, tied to their connector.
- Automatic mutual linking: filling in a destination fills the matching cavity at
  the other end, colour and section included.
- Consistency check: mismatched cross-references, missing cavities, one-way
  references and wire properties that disagree between the two ends, each entry
  clickable and centred on the offending element.
- Two-ends rule: the same wire colour across three or more connectors is
  reported as a wiring mistake, with plain black exempt as ground.
- Wire list generated from the tables, mirrored pairs collapsed, exportable as
  CSV, SVG, PNG or printed.
- Bilingual interface, Italian and English, switchable at runtime.
- Command palette (`Ctrl+K`) listing every action with its shortcut.
- Plugin system: commands, validation rules, exporters, connector symbols and
  colour names, installable without recompiling. See `docs/PLUGINS.md`.
- Light and dark themes. The drawing sheet stays light in both, because that is
  what gets printed.
- Touch support, high-density screens, and an offcanvas menu on tablets and
  phones.
- Guarded autosave that warns when browser storage is full, and a warning when
  the same drawing is open in two tabs.
- Single-file build (`npm run build:standalone`): one HTML file that opens on a
  double click, with no server.
