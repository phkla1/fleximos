import { inflateRawSync } from "node:zlib";

// Minimal, dependency-free .xlsx reader — just enough to turn a Speedaf
// Delivery-Waybill export into rows. An .xlsx is a ZIP of XML; we read the
// central directory, inflate the sheet + shared strings, and map cells by the
// header row. Shared by the manual upload path and the headless pull connector
// so there is exactly one parser to trust.

type ZipEntry = { name: string; method: number; offset: number; compSize: number };

function readZipEntries(buffer: Buffer): Map<string, Buffer> {
  // Locate the End Of Central Directory record (scan back for its signature).
  let eocd = -1;
  for (let i = buffer.length - 22; i >= 0; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("Not a valid .xlsx (no ZIP end-of-directory).");
  const entryCount = buffer.readUInt16LE(eocd + 10);
  let pointer = buffer.readUInt32LE(eocd + 16);
  const entries: ZipEntry[] = [];
  for (let n = 0; n < entryCount; n++) {
    if (buffer.readUInt32LE(pointer) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(pointer + 10);
    const compSize = buffer.readUInt32LE(pointer + 20);
    const nameLen = buffer.readUInt16LE(pointer + 28);
    const extraLen = buffer.readUInt16LE(pointer + 30);
    const commentLen = buffer.readUInt16LE(pointer + 32);
    const offset = buffer.readUInt32LE(pointer + 42);
    const name = buffer.toString("utf8", pointer + 46, pointer + 46 + nameLen);
    entries.push({ name, method, offset, compSize });
    pointer += 46 + nameLen + extraLen + commentLen;
  }
  const files = new Map<string, Buffer>();
  for (const entry of entries) {
    // Local file header: recompute data start from its own name/extra lengths.
    if (buffer.readUInt32LE(entry.offset) !== 0x04034b50) continue;
    const nameLen = buffer.readUInt16LE(entry.offset + 26);
    const extraLen = buffer.readUInt16LE(entry.offset + 28);
    const dataStart = entry.offset + 30 + nameLen + extraLen;
    const raw = buffer.subarray(dataStart, dataStart + entry.compSize);
    files.set(entry.name, entry.method === 8 ? inflateRawSync(raw) : Buffer.from(raw));
  }
  return files;
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, code) => String.fromCharCode(parseInt(code, 16)));
}

function parseSharedStrings(xml: string | undefined): string[] {
  if (!xml) return [];
  const strings: string[] = [];
  for (const si of xml.match(/<si>[\s\S]*?<\/si>/g) || []) {
    const parts = [...si.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((match) => decodeXmlEntities(match[1]));
    strings.push(parts.join(""));
  }
  return strings;
}

// Column letters ("A","AB") -> zero-based index.
function columnIndex(ref: string): number {
  const letters = ref.replace(/\d+/g, "");
  let index = 0;
  for (const char of letters) index = index * 26 + (char.charCodeAt(0) - 64);
  return index - 1;
}

function cellValue(cell: string, shared: string[]): string {
  const typeMatch = cell.match(/\st="([^"]+)"/);
  const type = typeMatch ? typeMatch[1] : "";
  if (type === "inlineStr") {
    const inline = cell.match(/<t[^>]*>([\s\S]*?)<\/t>/);
    return inline ? decodeXmlEntities(inline[1]) : "";
  }
  const valueMatch = cell.match(/<v>([\s\S]*?)<\/v>/);
  if (!valueMatch) return "";
  const value = valueMatch[1];
  if (type === "s") return shared[Number(value)] ?? "";
  return decodeXmlEntities(value);
}

function parseSheet(xml: string, shared: string[]): string[][] {
  const rows: string[][] = [];
  for (const rowXml of xml.match(/<row[\s\S]*?<\/row>/g) || []) {
    const cells = rowXml.match(/<c\b[^>]*\/>|<c\b[\s\S]*?<\/c>/g) || [];
    const values: string[] = [];
    for (const cell of cells) {
      const refMatch = cell.match(/\sr="([A-Z]+)\d+"/);
      const index = refMatch ? columnIndex(refMatch[1]) : values.length;
      values[index] = cellValue(cell, shared);
    }
    rows.push([...values].map((value) => value ?? ""));
  }
  return rows;
}

// Header text -> our field name. Tolerant to Speedaf's exact wording.
function fieldFor(header: string): string | null {
  const value = header.toLowerCase().trim();
  if (value.includes("waybill") && value.includes("status")) return "waybill_status";
  if (value.includes("waybill") && (value.includes("no") || value.includes("number"))) return "waybill_no";
  // Site Delivery Overview schema (the report we actually pull):
  if (value.includes("delivery site")) return "delivery_site";
  if (value === "delivery courier" || value.includes("delivery courier")) return "courier";
  if (value.includes("collection time")) return "collection_time";
  if (value.includes("delivery time")) return "delivery_time";
  if (value.includes("returned")) return "returned_flag";
  if (value === "customer") return "customer";
  // Delivery Waybill Inquiry schema (legacy manual uploads still parse):
  if (value.includes("courier") || value.includes("deliveryman") || value.includes("rider")) return "courier";
  if (value.includes("last scan time") || (value.includes("scan") && value.includes("time"))) return "last_scan_time";
  if (value.includes("site of last scan")) return "site_of_last_scan";
  if (value.includes("last scan")) return "last_scan";
  if (value.includes("delivery type")) return "delivery_type";
  if (value.includes("attemp")) return "attempts";
  return null;
}

export type ParsedDeliveryRow = {
  waybill_no?: string;
  waybill_status?: string;
  last_scan?: string;
  last_scan_time?: string;
  site_of_last_scan?: string;
  delivery_type?: string;
  courier?: string;
  attempts?: string;
  // Site Delivery Overview fields:
  delivery_site?: string;
  delivery_time?: string;
  collection_time?: string;
  returned_flag?: string;
  customer?: string;
};

// Read the first worksheet of an .xlsx into a raw string grid (every row,
// header included) — the generic primitive the batch importers map by their own
// column headers. The Speedaf-specific parseDeliveryExport builds on the same
// internals; this just exposes the grid before any column mapping.
export function parseWorkbook(buffer: Buffer): string[][] {
  const files = readZipEntries(buffer);
  const shared = parseSharedStrings(files.get("xl/sharedStrings.xml")?.toString("utf8"));
  const sheetName = [...files.keys()].find((name) => /^xl\/worksheets\/sheet1\.xml$/.test(name))
    || [...files.keys()].find((name) => /^xl\/worksheets\/.*\.xml$/.test(name));
  if (!sheetName) throw new Error("No worksheet found in the .xlsx.");
  return parseSheet(files.get(sheetName)!.toString("utf8"), shared);
}

// Every worksheet of an .xlsx as { name, grid }, with the tab names resolved
// through workbook.xml + its rels (the physical sheetN.xml order does NOT match
// tab order). Needed when a workbook carries several tabs and the one we want is
// identified by its contents, not its position — e.g. the inDrive export, whose
// populated tabs sit behind a template tab at sheet1. Reuses the same ZIP/shared-
// string/sheet primitives as parseWorkbook.
export function parseWorkbookSheets(buffer: Buffer): Array<{ name: string; grid: string[][]; hidden: boolean }> {
  const files = readZipEntries(buffer);
  const shared = parseSharedStrings(files.get("xl/sharedStrings.xml")?.toString("utf8"));
  const workbook = files.get("xl/workbook.xml")?.toString("utf8") || "";
  const rels = files.get("xl/_rels/workbook.xml.rels")?.toString("utf8") || "";
  // rId -> worksheet file path (targets are relative to the xl/ folder).
  const targetById = new Map<string, string>();
  for (const rel of rels.match(/<Relationship\b[^>]*\/>/g) || []) {
    const id = rel.match(/\bId="([^"]+)"/)?.[1];
    const target = rel.match(/\bTarget="([^"]+)"/)?.[1];
    if (id && target && /worksheet/i.test(rel)) {
      targetById.set(id, `xl/${target.replace(/^\/?xl\//, "").replace(/^\.\//, "")}`);
    }
  }
  const sheets: Array<{ name: string; grid: string[][]; hidden: boolean }> = [];
  for (const tag of workbook.match(/<sheet\b[^>]*\/>/g) || []) {
    const name = decodeXmlEntities(tag.match(/\bname="([^"]*)"/)?.[1] || "");
    const rid = tag.match(/r:id="([^"]+)"/)?.[1] || "";
    // Excel marks a tab the user can't see as state="hidden" (or "veryHidden").
    const hidden = /\bstate="(hidden|veryHidden)"/i.test(tag);
    const path = targetById.get(rid);
    const xml = path ? files.get(path)?.toString("utf8") : undefined;
    sheets.push({ name, grid: xml ? parseSheet(xml, shared) : [], hidden });
  }
  return sheets;
}

// An Excel/Google-Sheets date serial to an ISO calendar date (YYYY-MM-DD). The
// 1900 date system with offset 25569 (days from 1899-12-30 to the Unix epoch);
// the fractional part (time of day) is dropped to the day it falls on. Dates in
// an .xlsx are stored as these serials, and this reader has no number-format
// layer, so callers convert the columns they know to be dates themselves.
export function excelSerialToISODate(serial: number | string): string | null {
  const value = typeof serial === "number" ? serial : Number(String(serial).trim());
  if (!Number.isFinite(value) || value <= 0) return null;
  const ms = Math.floor(value - 25569) * 86400000;
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
}

// A comma/tab-separated sheet into the same raw grid, so an importer can accept a
// CSV template (what we hand out) or an .xlsx without a separate code path. RFC
// 4180 quoting: "" is an escaped quote inside a quoted field.
export function parseDelimited(text: string): string[][] {
  const clean = text.replace(/^﻿/, "");       // strip a UTF-8 BOM Excel adds
  const delimiter = clean.includes("\t") && !clean.includes(",") ? "\t" : ",";
  const grid: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const char = clean[i];
    if (quoted) {
      if (char === '"') {
        if (clean[i + 1] === '"') { field += '"'; i++; }
        else quoted = false;
      } else field += char;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === delimiter) { row.push(field); field = ""; }
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && clean[i + 1] === "\n") i++;
      row.push(field); field = "";
      grid.push(row); row = [];
    } else field += char;
  }
  if (field.length || row.length) { row.push(field); grid.push(row); }
  return grid;
}

export function parseDeliveryExport(buffer: Buffer): ParsedDeliveryRow[] {
  const files = readZipEntries(buffer);
  const shared = parseSharedStrings(files.get("xl/sharedStrings.xml")?.toString("utf8"));
  // First worksheet by convention.
  const sheetName = [...files.keys()].find((name) => /^xl\/worksheets\/sheet1\.xml$/.test(name))
    || [...files.keys()].find((name) => /^xl\/worksheets\/.*\.xml$/.test(name));
  if (!sheetName) throw new Error("No worksheet found in the .xlsx.");
  const grid = parseSheet(files.get(sheetName)!.toString("utf8"), shared);
  if (!grid.length) return [];
  const header = grid[0].map(fieldFor);
  const rows: ParsedDeliveryRow[] = [];
  for (let r = 1; r < grid.length; r++) {
    const cells = grid[r];
    if (!cells.some((cell) => String(cell).trim() !== "")) continue;
    const row: Record<string, string> = {};
    header.forEach((field, index) => {
      if (field && cells[index] !== undefined) row[field] = String(cells[index]).trim();
    });
    if (Object.keys(row).length) rows.push(row);
  }
  return rows;
}
