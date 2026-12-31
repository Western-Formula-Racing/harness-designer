/**
 * Data model. Single source of truth for the whole application: it is at once
 * the `.json` file format, the autosave payload and the undo snapshot. It must
 * stay serializable with `JSON.stringify`.
 */

/** Format version. Documents without the field are accepted as they are. */
export const DOC_VERSION = 1;

export type NodeKind = "junction" | "connector";

/**
 * Termination style. The five built-in values are listed, but plugins may
 * register their own, which is why the type stays open to any string.
 */
export type ConnectorStyle = "plug" | "ring" | "faston" | "pin" | "splice" | "none" | (string & {});

export interface HNode {
  id: string;
  x: number;
  y: number;
  kind: NodeKind;
  /** Connector name (C1, P1, W1…). Empty for junctions. */
  name: string;
  style: ConnectorStyle;
  /** Note references, e.g. "[1, 5]". */
  refs: string;
  /**
   * The connector this one mates with, if any. Always reciprocal: the other
   * node names this one back, and `normalizeDoc` drops a link that does not.
   *
   * A mated pair is a joint in the harness, not a wire. Cavity 3 of one is
   * cavity 3 of the other, and the wire arriving at the joint and the wire
   * leaving it are two different wires that may well be two different colours.
   */
  mate?: string;
  /**
   * The way the connector points, when it has been said rather than worked out.
   *
   * Absent, it faces along the branch attached to it, which is right almost
   * always and is what every drawing made before this did. Set, it faces where
   * it was told: the symbol turns, its name follows, and in a square drawing
   * the cable leaves it along that axis.
   */
  facing?: "right" | "left" | "up" | "down";
  /** How long the stub of a CAN splice is to be, in mm, while it goes to no connector yet. */
  stub?: string;
}

export interface Segment {
  id: string;
  /** id of the start node */
  a: string;
  /** id of the end node */
  b: string;
  /** Length as free text, e.g. "600 mm". */
  len: string;
  refs: string;
  /**
   * Points the branch bends through on its way from `a` to `b`, in order.
   *
   * Absent, which is the usual case, the branch is left to find its own way:
   * straight, or squared off automatically when the drawing is drawn square.
   * Present, it goes exactly this way and nothing rearranges it.
   *
   * A bend is not a node: nothing joins there, no wire ends there and it
   * carries no name: it only says the cable turns. Making it a node instead
   * would put a junction into the routing graph that no wire ever leaves by,
   * and every count of branches in the drawing would go wrong.
   */
  points?: Point[];
  /**
   * Turns an automatic corner the other way: across then along, rather than
   * along then across. Only ever consulted on a branch that has no bends of its
   * own in a drawing that is square.
   */
  flip?: boolean;
}

export interface Inline {
  id: string;
  /** id of the segment the label sits on */
  seg: string;
  /** parametric position along the segment, within [T_MIN, T_MAX] */
  t: number;
  text: string;
  color: string;
}

/**
 * `table` is any ordinary table, a connector's cavity table among them; `title`
 * is the title block. `housings` and `terminations` are the two catalogues a
 * drawing keeps of what its connectors are made of: there is at most one of
 * each, and the cavity tables point into them by name.
 */
export type TableKind = "table" | "title" | "housings" | "terminations";

export interface Table {
  id: string;
  x: number;
  y: number;
  kind: TableKind;
  title?: string;
  head?: string[];
  rows: string[][];
  /** id of the connector this cavity table belongs to. */
  node?: string;
  /**
   * Automatic mutual linking. While enabled (the default, i.e. field absent),
   * filling in a destination here also fills the matching cavity in the table
   * at the other end. Disabling it isolates the table: it writes to no other
   * connector and no other connector writes to it.
   */
  autoLink?: boolean;
  /**
   * The name the connector had when it was turned into a splice, kept while
   * nothing on the sheet answers to the table: that is what tells a table left
   * behind by a splice, whose wires now go nowhere, from one that was never
   * given a connector.
   */
  spliced?: string;
  /**
   * The housing this cavity table's connector is made of, by the name it has in
   * the housing table. Absent when none has been picked, which is also what it
   * goes back to when that housing is deleted from the table.
   */
  housing?: string;
  /**
   * In a housing or termination table: the symbol each entry is drawn with,
   * keyed by its name. An entry with none is drawn with the generic one.
   */
  symbols?: Record<string, string>;
  /**
   * What connector a cavity table is the pin-out of, which is what its Type line
   * says and what gives it its pins. Absent, as in every drawing made before
   * there were types, the table has no Type line.
   */
  connector?: TableConnector;
  /**
   * Folded into a tag with its name, and where the table is from its connector
   * for when it is opened. Absent, the table is drawn.
   */
  collapsed?: Point;
  /**
   * For a wire that goes to a splice, the pins it comes out at, by row. Worked
   * out after every edit, never read from a file.
   */
  beyond?: Record<string, Beyond>;
  /**
   * What the tag of a CAN splice says instead of a name, which is also what tells
   * its table from the others: it is never opened. Worked out after every edit,
   * never read from a file.
   */
  tag?: string;
}

/** Where a wire comes out past a splice, shared out between the To and the PIN cell. */
export interface Beyond {
  /** a connector whose pins are in `pins`, or ends of several, `C1.2, C3.4` */
  to: string;
  pins?: string;
}

export interface TableConnector {
  /** id of the connector type, or empty while none has been picked */
  type: string;
  /** the picture of its face is shown in the table */
  open?: boolean;
  /** the picture is shown instead of the rows, whether or not it is open in the table */
  only?: boolean;
}

export interface DocMeta {
  title: string;
  description: string;
  partNumber: string;
  revision: string;
  company: string;
  drawnBy: string;
  date: string;
}

export interface HarnessDoc {
  version: number;
  meta: DocMeta;
  nodes: HNode[];
  segments: Segment[];
  inlines: Inline[];
  tables: Table[];
  /**
   * Where the boxes sit in the schematic view, keyed by connector name.
   *
   * The schematic is worked out from the drawing and lays itself out on its
   * own, so this holds only the boxes somebody has moved by hand: a name that
   * is not here is placed automatically. It is part of the document because it
   * is a decision about how this harness reads, not a setting of the program,
   * so it is saved with the file, it is undoable, and reopening the drawing
   * somewhere else finds the schematic laid out the way it was left.
   */
  schematic?: Record<string, Point>;
  /**
   * Every branch runs horizontally or vertically, cornering by itself wherever
   * its two ends do not line up.
   *
   * A property of the drawing and not a setting of the program: it decides the
   * shape of what is on the sheet, so it is saved with it, it is undoable, and
   * a drawing already laid out on the diagonal keeps its layout when opened
   * rather than being squared off underneath the person who drew it.
   */
  square?: boolean;
  /**
   * The unit wire sizes are written in: the Section column is headed with it
   * and holds bare numbers in it. Absent in a drawing that has never been given
   * one, whose sizes are then read from how its column is headed.
   */
  wireUnit?: WireUnit;
  /** Starting point for new wires. Absent when none has been set. */
  defaults?: WireDefaults;
  /**
   * Colours the two-ends rule leaves out, as cells write them, besides plain
   * black. Absent when there are none.
   */
  exemptColors?: string[];
  /** The nets this drawing uses. Absent when there are none. */
  nets?: Net[];
  /** How long a branch is drawn for what it measures. Absent when never set. */
  scale?: DrawingScale;
  /** Wires bought and cut as one piece. Absent when there are none. */
  cables?: Cable[];
  /** The boxes the harness plugs into. Absent when there are none. */
  modules?: Module[];
}

/** A box the harness plugs into, such as an ECU: what it is, and what each of its pins is for. */
export interface Module {
  id: string;
  /** top left corner of the enclosure */
  x: number;
  y: number;
  name: string;
  partNumber: string;
  revision: string;
  maker: string;
  notes: string;
  sockets: ModuleSocket[];
  /** the edge its connectors are on; absent, the bottom one */
  side?: "left" | "up" | "right";
  /** the netlist its connectors were read from */
  board?: ModuleBoard;
}

/** What is kept of a netlist: the nets on the pins of the connectors that were taken from it. */
export interface ModuleBoard {
  /** name of the file */
  file: string;
  /** when it was read */
  date: string;
  /** by the part's reference and its pin; a pin with nothing on it is not there */
  nets: Record<string, Record<string, string>>;
}

/** One connector of a module. */
export interface ModuleSocket {
  id: string;
  /** what the module calls it, e.g. `J1` */
  name: string;
  /** the type of the harness connector that plugs into it, or empty for one that is not in the list */
  type: string;
  pins: ModulePin[];
  /** reference of the part of the board it is on, where it was read from a netlist */
  part?: string;
  /** id of the harness connector plugged into it */
  node?: string;
}

export interface ModulePin {
  pin: string;
  /** the pin of the board's part it is, which may be numbered on across several connectors */
  at?: string;
  /** what the board calls it */
  board?: string;
  /** the one net the pin has to be on, or empty when it is not for one in particular */
  net: string;
  /** the type of net it takes, any of them; not there when it is for one net */
  type?: NetType;
  /** the type chosen for a pin like it, offered here until somebody confirms it */
  suggest?: NetType;
}

export interface Cable {
  name: string;
  twisted: boolean;
  shielded: boolean;
  /** how many wires it has; zero when nobody has said */
  cores: number;
  /** where the shield is grounded, one entry for each end that is */
  grounds?: CableGround[];
}

export interface CableGround {
  /** connector or splice at that end of the cable */
  end: string;
  /** what the drain goes to: a pin, a splice, or free text such as "shell" */
  to: string;
}

export interface DrawingScale {
  /** off, the value is kept and the branches are drawn as they were placed */
  on: boolean;
  /** millimetres that one square of the grid stands for */
  mmPerSquare: number;
}

/** How the pins of a net are wired together: at one splice, each from one pin, or one after the other. */
export type NetJoin = "splice" | "separate" | "daisy";

/** What kind of thing a net carries. */
export type NetType = "PWR_24V" | "PWR_5V" | "PWR_SW" | "GROUND" | "SIGNAL" | "5V_SIGNAL" | "SAFETY_LOOP";

export interface Net {
  name: string;
  /** what it carries, where somebody has said; absent, it is what its name says */
  type?: NetType;
  /** colour as a cell writes it; empty when none has been picked */
  color: string;
  join: NetJoin;
  /** the pin separate wires start from, `C1.3`; only read when `join` is "separate" */
  from?: string;
  /** connectors in the order a daisy chain visits them; those left out follow at the end */
  order?: string[];
  /** the size its wires have, a bare number in the drawing's unit; absent, the drawing's default */
  size?: string;
}

/** What a pin in use has where nothing is written; never put over what is. */
export interface WireDefaults {
  /** colour as a cell writes it */
  color: string;
  /** wire size, a bare number in the drawing's unit */
  size: string;
}

/** Metric cross-section, or American Wire Gauge. */
export type WireUnit = "mm2" | "awg";

export type EntityType = "node" | "segment" | "inline" | "table" | "module";

export interface Selection {
  type: EntityType;
  id: string;
}

export interface Viewport {
  x: number;
  y: number;
  /** scale factor */
  k: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A problem reported by the consistency check. */
export interface Issue {
  /** id of the rule that produced it (useful to plugins) */
  rule: string;
  severity: "error" | "warning";
  message: string;
  /** element to select when the problem is clicked */
  target?: Selection;
  /** the wire colour the problem is about, when it is about one */
  color?: string;
  /** the listed net the problem is about, to be shown in the Nets panel */
  net?: string;
}

/** One row of the wire list. */
export interface WireRow {
  index: number;
  from: string;
  to: string;
  func: string;
  color: string;
  section: string;
  /** the net the wire is on, when either end names one */
  net?: string;
  /** the cable the wire is in, when either end names one */
  cable?: string;
  /** the two ends write different lengths, so neither can be cut to */
  lengthClash?: boolean;
  /**
   * Cut length in millimetres: the one written for the wire, or else the sum of
   * the branches it runs through.
   * Absent when the route is unknown or any branch on the way carries no
   * readable length: an unknown length has to stay visibly unknown, because a
   * wire cut to a guessed figure is scrap.
   */
  lengthMm?: number;
}
