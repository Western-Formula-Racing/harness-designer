/**
 * Writes an Excel workbook (`.xlsx`): cells with a few styles, links between
 * sheets and pictures. It is what the export needs and no more, written here
 * because the application has no dependencies.
 *
 * An `.xlsx` is a zip of XML files. The zip only stores and does not compress:
 * the pictures are most of it and are compressed already.
 */

export interface CellStyle {
  bold?: boolean;
  /** points; 11 when absent */
  size?: number;
  /** text colour, `#rrggbb` */
  color?: string;
  /** background, `#rrggbb` */
  fill?: string;
  border?: boolean;
  wrap?: boolean;
  /** numbers too, which otherwise go to the right */
  left?: boolean;
}

export interface Cell {
  value: string | number;
  style?: CellStyle;
  /** name of the sheet the cell leads to */
  link?: string;
}

export interface Picture {
  png: Uint8Array;
  /** cell its corner sits in, from zero */
  col: number;
  row: number;
  /** pixels it is shown at, whatever it holds */
  width: number;
  height: number;
  /** what it shows, for who cannot see it */
  alt: string;
}

export interface Sheet {
  /** as `sheetNames` gives it */
  name: string;
  /** an undefined cell is left empty */
  rows: (Cell | undefined)[][];
  /** in characters */
  widths?: number[];
  /** rows that stay at the top, and that filters are put on the last of */
  frozen?: number;
  filter?: boolean;
  pictures?: Picture[];
  landscape?: boolean;
  /** printed on one page, however tall; otherwise only as wide as one */
  onePage?: boolean;
}

/* ---------------- names ---------------- */

/** Names Excel accepts for sheets: no reserved characters, 31 at most, and none twice whatever the case. */
export function sheetNames(wanted: readonly string[]): string[] {
  // Excel keeps this one for itself
  const used = new Set(["history"]);
  return wanted.map((name) => {
    const clean =
      printable(name)
        .replace(/[[\]:*?/\\]/g, " ")
        .replace(/\s+/g, " ")
        .replace(/^[\s']+|[\s']+$/g, "") || "Sheet";
    for (let n = 1; ; n++) {
      const end = n > 1 ? ` (${n})` : "";
      // cut between characters: half an emoji is no character at all
      const out = printable(clean.slice(0, 31 - end.length)).replace(/[\s']+$/, "") + end;
      if (used.has(out.toLowerCase())) continue;
      used.add(out.toLowerCase());
      return out;
    }
  });
}

/** `A`, `B` … `Z`, `AA` … */
export const columnName = (index: number): string =>
  (index >= 26 ? columnName(Math.floor(index / 26) - 1) : "") + String.fromCharCode(65 + (index % 26));

/* ---------------- XML ---------------- */

/** Text without the characters XML cannot hold, which Excel calls a damaged file. */
const printable = (value: string): string =>
  Array.from(value)
    .filter((ch) => {
      const code = ch.codePointAt(0)!;
      return code >= 0x20
        ? !(code >= 0xd800 && code <= 0xdfff) && code !== 0xfffe && code !== 0xffff
        : ch === "\n" || ch === "\t";
    })
    .join("");

const xml = (value: string): string =>
  printable(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** What Excel would read as the code of a character, such as `_x0041_`, written so that it stays as it is. */
const cellText = (value: string): string =>
  value.slice(0, MAX_TEXT).replace(/_(?=x[0-9A-Fa-f]{4}_)/g, "_x005F_");

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const DOC_RELS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE_RELS = "http://schemas.openxmlformats.org/package/2006/relationships";
const DRAWING = "http://schemas.openxmlformats.org/drawingml/2006";
/** Excel measures pictures in these, 9525 to a pixel. */
const EMU = 9525;
/** The longest text a cell can hold. */
const MAX_TEXT = 32767;

const argb = (hex: string): string => {
  const h = hex.replace("#", "");
  return `FF${(h.length === 3 ? Array.from(h, (c) => c + c).join("") : h).toUpperCase()}`;
};

/** Collects the styles in use: a cell names its own by where it is in the list. */
class Styles {
  private fonts = ['<font><sz val="11"/><name val="Calibri"/><family val="2"/></font>'];
  // the first two are fixed by the format
  private fills = [
    '<fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill>',
  ];
  private formats = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'];

  private static place(list: string[], item: string): number {
    const at = list.indexOf(item);
    return at >= 0 ? at : list.push(item) - 1;
  }

  id(style: CellStyle | undefined): number {
    if (!style) return 0;
    const font = Styles.place(
      this.fonts,
      `<font>${style.bold ? "<b/>" : ""}<sz val="${style.size ?? 11}"/>` +
        `${style.color ? `<color rgb="${argb(style.color)}"/>` : ""}<name val="Calibri"/><family val="2"/></font>`,
    );
    const fill = style.fill
      ? Styles.place(
          this.fills,
          `<fill><patternFill patternType="solid"><fgColor rgb="${argb(style.fill)}"/><bgColor indexed="64"/></patternFill></fill>`,
        )
      : 0;
    const align = `<alignment vertical="center"${style.left ? ' horizontal="left"' : ""}${style.wrap ? ' wrapText="1"' : ""}/>`;
    return Styles.place(
      this.formats,
      `<xf numFmtId="0" fontId="${font}" fillId="${fill}" borderId="${style.border ? 1 : 0}" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">${align}</xf>`,
    );
  }

  toXml(): string {
    const list = (tag: string, items: string[]): string =>
      `<${tag} count="${items.length}">${items.join("")}</${tag}>`;
    const side = (name: string): string => `<${name} style="thin"><color rgb="FFB8C0CA"/></${name}>`;
    return (
      `${HEAD}<styleSheet xmlns="${MAIN}">` +
      list("fonts", this.fonts) +
      list("fills", this.fills) +
      list("borders", [
        "<border><left/><right/><top/><bottom/><diagonal/></border>",
        `<border>${["left", "right", "top", "bottom"].map(side).join("")}<diagonal/></border>`,
      ]) +
      list("cellStyleXfs", ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>']) +
      list("cellXfs", this.formats) +
      list("cellStyles", ['<cellStyle name="Normal" xfId="0" builtinId="0"/>']) +
      "</styleSheet>"
    );
  }
}

const quoted = (sheet: string): string => `'${sheet.replace(/'/g, "''")}'`;

function sheetXml(sheet: Sheet, styles: Styles, selected: boolean): string {
  const links: string[] = [];
  const width = Math.max(1, ...sheet.rows.map((r) => r.length));
  const rows = sheet.rows
    .map((row, r) => {
      const cells = row
        .map((cell, c) => {
          if (!cell) return "";
          const ref = `${columnName(c)}${r + 1}`;
          const s = styles.id(cell.style);
          if (cell.link)
            links.push(
              `<hyperlink ref="${ref}" location="${xml(`${quoted(cell.link)}!A1`)}" display="${xml(String(cell.value))}"/>`,
            );
          if (typeof cell.value === "number") return `<c r="${ref}" s="${s}"><v>${cell.value}</v></c>`;
          if (!cell.value) return `<c r="${ref}" s="${s}"/>`;
          // text kept in the cell itself is never read as a formula, whatever it starts with
          return `<c r="${ref}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${xml(cellText(cell.value))}</t></is></c>`;
        })
        .join("");
      return cells && `<row r="${r + 1}">${cells}</row>`;
    })
    .join("");

  const { frozen = 0 } = sheet;
  const pane = frozen
    ? `<pane ySplit="${frozen}" topLeftCell="A${frozen + 1}" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft"/>`
    : "";
  const cols = (sheet.widths ?? [])
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
    .join("");
  // the order of these is part of the format
  return (
    `${HEAD}<worksheet xmlns="${MAIN}" xmlns:r="${DOC_RELS}">` +
    `<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>` +
    `<sheetViews><sheetView showGridLines="0"${selected ? ' tabSelected="1"' : ""} workbookViewId="0">${pane}</sheetView></sheetViews>` +
    `<sheetFormatPr defaultRowHeight="15"/>` +
    (cols && `<cols>${cols}</cols>`) +
    `<sheetData>${rows}</sheetData>` +
    (sheet.filter && sheet.rows.length > frozen
      ? `<autoFilter ref="A${frozen}:${columnName(width - 1)}${sheet.rows.length}"/>`
      : "") +
    (links.length ? `<hyperlinks>${links.join("")}</hyperlinks>` : "") +
    `<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>` +
    `<pageSetup orientation="${sheet.landscape ? "landscape" : "portrait"}" fitToWidth="1" fitToHeight="${sheet.onePage ? 1 : 0}"/>` +
    (sheet.pictures?.length ? '<drawing r:id="rId1"/>' : "") +
    `</worksheet>`
  );
}

const drawingXml = (pictures: readonly Picture[]): string =>
  `${HEAD}<xdr:wsDr xmlns:xdr="${DRAWING}/spreadsheetDrawing" xmlns:a="${DRAWING}/main">` +
  pictures
    .map((p, i) => {
      const size = `cx="${Math.round(p.width * EMU)}" cy="${Math.round(p.height * EMU)}"`;
      return (
        `<xdr:oneCellAnchor><xdr:from><xdr:col>${p.col}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${p.row}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>` +
        `<xdr:ext ${size}/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${i + 2}" name="Picture ${i + 1}" descr="${xml(p.alt)}"/>` +
        `<xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>` +
        `<xdr:blipFill><a:blip xmlns:r="${DOC_RELS}" r:embed="rId${i + 1}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>` +
        `<xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${size}/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr>` +
        `</xdr:pic><xdr:clientData/></xdr:oneCellAnchor>`
      );
    })
    .join("") +
  "</xdr:wsDr>";

const rels = (items: readonly { type: string; target: string }[]): string =>
  `${HEAD}<Relationships xmlns="${PACKAGE_RELS}">` +
  items
    .map(
      ({ type, target }, i) =>
        `<Relationship Id="rId${i + 1}" Type="${DOC_RELS}/${type}" Target="${target}"/>`,
    )
    .join("") +
  "</Relationships>";

/* ---------------- workbook ---------------- */

/** The workbook as the bytes of its file. The sheets come in the order given, the first one open. */
export function writeXlsx(sheets: readonly Sheet[]): Uint8Array<ArrayBuffer> {
  const styles = new Styles();
  const files: { name: string; data: Uint8Array }[] = [];
  const encoder = new TextEncoder();
  const add = (name: string, content: string): void =>
    void files.push({ name, data: encoder.encode(content) });

  let types =
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>';
  const part = (path: string, type: string): void => {
    types += `<Override PartName="/${path}" ContentType="application/vnd.openxmlformats-officedocument.${type}+xml"/>`;
  };
  part("xl/workbook.xml", "spreadsheetml.sheet.main");
  part("xl/styles.xml", "spreadsheetml.styles");

  let drawings = 0;
  let images = 0;
  sheets.forEach((sheet, i) => {
    const path = `xl/worksheets/sheet${i + 1}.xml`;
    add(path, sheetXml(sheet, styles, i === 0));
    part(path, "spreadsheetml.worksheet");
    if (!sheet.pictures?.length) return;
    drawings++;
    add(
      `xl/worksheets/_rels/sheet${i + 1}.xml.rels`,
      rels([{ type: "drawing", target: `../drawings/drawing${drawings}.xml` }]),
    );
    add(`xl/drawings/drawing${drawings}.xml`, drawingXml(sheet.pictures));
    part(`xl/drawings/drawing${drawings}.xml`, "drawing");
    const targets = sheet.pictures.map((picture) => {
      images++;
      files.push({ name: `xl/media/image${images}.png`, data: picture.png });
      return { type: "image", target: `../media/image${images}.png` };
    });
    add(`xl/drawings/_rels/drawing${drawings}.xml.rels`, rels(targets));
  });

  add("xl/styles.xml", styles.toXml());
  const filters = sheets.flatMap((s, i) =>
    s.filter && s.rows.length > (s.frozen ?? 0)
      ? [
          `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">${xml(
            `${quoted(s.name)}!$A$${s.frozen ?? 0}:$${columnName(Math.max(1, ...s.rows.map((r) => r.length)) - 1)}$${s.rows.length}`,
          )}</definedName>`,
        ]
      : [],
  );
  add(
    "xl/workbook.xml",
    `${HEAD}<workbook xmlns="${MAIN}" xmlns:r="${DOC_RELS}"><sheets>` +
      sheets.map((s, i) => `<sheet name="${xml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("") +
      `</sheets>${filters.length ? `<definedNames>${filters.join("")}</definedNames>` : ""}</workbook>`,
  );
  add(
    "xl/_rels/workbook.xml.rels",
    rels([
      ...sheets.map((_, i) => ({ type: "worksheet", target: `worksheets/sheet${i + 1}.xml` })),
      { type: "styles", target: "styles.xml" },
    ]),
  );
  add("_rels/.rels", rels([{ type: "officeDocument", target: "xl/workbook.xml" }]));
  files.unshift({
    name: "[Content_Types].xml",
    data: encoder.encode(
      `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">${types}</Types>`,
    ),
  });
  return zip(files);
}

/* ---------------- zip ---------------- */

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of data) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** 1 January 1980, the first day a zip knows: the same drawing gives the same file. */
const DOS_DATE = 0x21;

function zip(files: readonly { name: string; data: Uint8Array }[]): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder();
  const entries = files.map(({ name, data }) => ({ name: encoder.encode(name), data, crc: crc32(data) }));
  const size = entries.reduce((sum, e) => sum + 76 + e.name.length * 2 + e.data.length, 22);
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  let at = 0;
  const u16 = (v: number): void => (view.setUint16(at, v, true), void (at += 2));
  const u32 = (v: number): void => (view.setUint32(at, v, true), void (at += 4));
  const bytes = (v: Uint8Array): void => (out.set(v, at), void (at += v.length));
  /** What both headers of a file say about it. */
  const about = (e: (typeof entries)[number]): void => {
    u16(20); // version needed
    u16(0x0800); // names in UTF-8
    u16(0); // stored
    u16(0);
    u16(DOS_DATE);
    u32(e.crc);
    u32(e.data.length);
    u32(e.data.length);
    u16(e.name.length);
    u16(0);
  };
  const starts = entries.map((e) => {
    const start = at;
    u32(0x04034b50);
    about(e);
    bytes(e.name);
    bytes(e.data);
    return start;
  });
  const directory = at;
  entries.forEach((e, i) => {
    u32(0x02014b50);
    u16(20);
    about(e);
    u16(0); // comment
    u16(0); // disk
    u16(0);
    u32(0);
    u32(starts[i]!);
    bytes(e.name);
  });
  const length = at - directory;
  u32(0x06054b50);
  u16(0);
  u16(0);
  u16(entries.length);
  u16(entries.length);
  u32(length);
  u32(directory);
  u16(0);
  return out;
}
