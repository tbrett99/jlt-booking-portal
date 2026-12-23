import { inflateRawSync } from "node:zlib";
import { readSheet } from "read-excel-file/node";
import { parseCsvRows } from "../shared/academy-quiz-csv";
import {
  AGENT_RATES_MAX_FILE_BYTES,
  AGENT_RATES_MAX_ROWS,
  prepareAgentRatesImportInputSchema,
  type AgentRateSourceRow,
} from "../shared/agent-rates-import";
import { TRPCError } from "@trpc/server";

const MAX_EXPANSION = 8 * 1024 * 1024;
const MAX_ENTRIES = 64;
const CELL_LIMITS = [800, 2000, 3000, 3000];
const fail = (): never => {
  throw new TRPCError({
    code: "BAD_REQUEST",
    message:
      "Use a valid XLSX or UTF-8 CSV with exactly Hotel Group / Company, Website, Action, Agent Rates headers (or Company, Website, Action, Rates), at most 100 rows and bounded plain-text cells. Active, encrypted or oversized workbooks are not supported.",
  });
};
const crcTable = Array.from({ length: 256 }, (_, i) => {
  let n = i;
  for (let j = 0; j < 8; j++) n = (n >>> 1) ^ (n & 1 ? 0xedb88320 : 0);
  return n >>> 0;
});
function crc32(bytes: Buffer): number {
  let n = 0xffffffff;
  for (let i = 0; i < bytes.length; i++)
    n = (n >>> 8) ^ crcTable[(n ^ bytes[i]) & 255];
  return (n ^ 0xffffffff) >>> 0;
}
function extras(bytes: Buffer): void {
  for (let at = 0; at < bytes.length; ) {
    if (at + 4 > bytes.length) fail();
    const id = bytes.readUInt16LE(at),
      length = bytes.readUInt16LE(at + 2);
    if (
      id === 1 ||
      id === 0x9901 ||
      id === 0x7075 ||
      at + 4 + length > bytes.length
    )
      fail();
    at += 4 + length;
  }
}
function inspectXml(name: string, bytes: Buffer): void {
  const xml = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (
    /<!DOCTYPE|<!ENTITY|<\?xml-stylesheet|vbaProject|macroEnabled|activeX|oleObject|externalLink|ddeLink|webExtension/i.test(
      xml
    )
  )
    fail();
  if (name.endsWith(".rels")) {
    // Hyperlinks are inert source data. No relationship may load an external workbook/template.
    for (const tag of Array.from(xml.matchAll(/<Relationship\b[^>]*>/g))) {
      if (
        /TargetMode\s*=\s*["']External["']/i.test(tag[0]) &&
        !/\/hyperlink["']/i.test(tag[0])
      )
        fail();
    }
  }
  if (!/^xl\/worksheets\/[^/]+\.xml$/.test(name)) return;
  // Formulas and merged data need manual CSV conversion; inert hyperlinks are never followed.
  if (/<(?:[\w]+:)?(?:f|formula|mergeCell)\b/i.test(xml)) fail();
  const rows = Array.from(xml.matchAll(/<(?:[\w]+:)?row\b[^>]*>/g));
  const cells = Array.from(xml.matchAll(/<(?:[\w]+:)?c\b[^>]*>/g));
  if (
    rows.length > AGENT_RATES_MAX_ROWS + 1 ||
    cells.length > 4 * (AGENT_RATES_MAX_ROWS + 1)
  )
    fail();
  for (const match of [...rows, ...cells]) {
    const tag = match[0];
    if (/&|<[\w]+:/.test(tag)) fail();
    const row = /^<row\b/.test(tag);
    const ref = /\br\s*=\s*["']([^"']*)["']/.exec(tag)?.[1];
    // Require explicit bounded coordinates rather than allowing adversarial implicit row/column growth.
    if (
      !ref ||
      !(
        row
          ? /^(?:[1-9]|[1-9][0-9]|10[01])$/
          : /^[A-D](?:[1-9]|[1-9][0-9]|10[01])$/
      ).test(ref)
    )
      fail();
  }
}
/** Validate bounded central metadata AND local entries/actual expansion before passing bytes to any XLSX parser. */
export function validateAgentRatesZip(bytes: Buffer): void {
  if (!bytes.length || bytes.length > AGENT_RATES_MAX_FILE_BYTES) fail();
  let end = -1;
  for (
    let at = bytes.length - 22;
    at >= Math.max(0, bytes.length - 65557);
    at--
  ) {
    if (
      bytes.readUInt32LE(at) === 0x06054b50 &&
      at + 22 + bytes.readUInt16LE(at + 20) === bytes.length
    ) {
      end = at;
      break;
    }
  }
  if (end < 0) fail();
  const count = bytes.readUInt16LE(end + 10),
    size = bytes.readUInt32LE(end + 12),
    start = bytes.readUInt32LE(end + 16);
  if (
    bytes.readUInt16LE(end + 4) ||
    bytes.readUInt16LE(end + 6) ||
    count !== bytes.readUInt16LE(end + 8) ||
    !count ||
    count > MAX_ENTRIES ||
    start + size !== end ||
    start === 0xffffffff ||
    size === 0xffffffff
  )
    fail();
  const names = new Set<string>();
  const ranges: { start: number; end: number }[] = [];
  let at = start,
    total = 0;
  for (let i = 0; i < count; i++) {
    if (at + 46 > end || bytes.readUInt32LE(at) !== 0x02014b50) fail();
    const flags = bytes.readUInt16LE(at + 8),
      method = bytes.readUInt16LE(at + 10),
      crc = bytes.readUInt32LE(at + 16),
      compressed = bytes.readUInt32LE(at + 20),
      expanded = bytes.readUInt32LE(at + 24);
    const nameLength = bytes.readUInt16LE(at + 28),
      extraLength = bytes.readUInt16LE(at + 30),
      commentLength = bytes.readUInt16LE(at + 32),
      local = bytes.readUInt32LE(at + 42);
    if (
      at + 46 + nameLength + extraLength + commentLength > end ||
      bytes.readUInt16LE(at + 34) ||
      flags & ~0x080e ||
      flags & 1 ||
      ![0, 8].includes(method) ||
      compressed === 0xffffffff ||
      expanded === 0xffffffff ||
      local === 0xffffffff
    )
      fail();
    const nameBytes = bytes.subarray(at + 46, at + 46 + nameLength),
      name = nameBytes.toString("utf8");
    const inertPrinterSettings =
      /^xl\/printerSettings\/printerSettings[0-9]+\.bin$/.test(name);
    if (
      !name ||
      name.length > 200 ||
      !/^[A-Za-z0-9_\-.[\] /]+$/.test(name) ||
      name.includes("..") ||
      name.startsWith("/") ||
      names.has(name) ||
      /(?:vba|macro|activeX|embeddings|externalLinks|connections|queryTables|customUI)/i.test(
        name
      ) ||
      (!/(?:\.xml|\.rels|\/)$/.test(name) && !inertPrinterSettings)
    )
      fail();
    names.add(name);
    extras(
      bytes.subarray(at + 46 + nameLength, at + 46 + nameLength + extraLength)
    );
    total += expanded;
    if (
      total > MAX_EXPANSION ||
      local + 30 > start ||
      bytes.readUInt32LE(local) !== 0x04034b50 ||
      flags !== bytes.readUInt16LE(local + 6) ||
      method !== bytes.readUInt16LE(local + 8)
    )
      fail();
    const localName = bytes.readUInt16LE(local + 26),
      localExtra = bytes.readUInt16LE(local + 28),
      dataStart = local + 30 + localName + localExtra,
      dataEnd = dataStart + compressed;
    if (
      dataEnd > start ||
      !bytes.subarray(local + 30, local + 30 + localName).equals(nameBytes)
    )
      fail();
    extras(bytes.subarray(local + 30 + localName, dataStart));
    if (
      !(flags & 8) &&
      (crc !== bytes.readUInt32LE(local + 14) ||
        compressed !== bytes.readUInt32LE(local + 18) ||
        expanded !== bytes.readUInt32LE(local + 22))
    )
      fail();
    let entryEnd = dataEnd;
    if (flags & 8) {
      const descriptor =
        bytes.readUInt32LE(dataEnd) === 0x08074b50 ? dataEnd + 4 : dataEnd;
      if (
        descriptor + 12 > start ||
        bytes.readUInt32LE(descriptor) !== crc ||
        bytes.readUInt32LE(descriptor + 4) !== compressed ||
        bytes.readUInt32LE(descriptor + 8) !== expanded
      )
        fail();
      entryEnd = descriptor + 12;
    }
    ranges.push({ start: local, end: entryEnd });
    const packed = bytes.subarray(dataStart, dataEnd);
    const unpacked =
      method === 0
        ? packed
        : inflateRawSync(packed, {
            maxOutputLength: Math.max(1, Math.min(expanded, MAX_EXPANSION)),
          });
    if (unpacked.length !== expanded || crc32(unpacked) !== crc) fail();
    if (!name.endsWith("/") && !inertPrinterSettings)
      inspectXml(name, unpacked);
    at += 46 + nameLength + extraLength + commentLength;
  }
  if (
    at !== end ||
    !names.has("[Content_Types].xml") ||
    !names.has("xl/workbook.xml")
  )
    fail();
  ranges.sort((a, b) => a.start - b.start);
  if (
    ranges[0].start !== 0 ||
    ranges.some((range, i) => range.end !== (ranges[i + 1]?.start ?? start))
  )
    fail();
}
function sourceRows(rows: unknown[][]): AgentRateSourceRow[] {
  if (!rows.length || rows.length > AGENT_RATES_MAX_ROWS + 1) fail();
  const header = rows[0];
  const headers = [
    ["Hotel Group / Company", "Website", "Action", "Agent Rates"],
    ["Company", "Website", "Action", "Rates"],
  ];
  if (
    header.length !== 4 ||
    !headers.some(expected =>
      header.every(
        (cell, i) =>
          typeof cell === "string" &&
          cell.replace(/^\uFEFF/, "").trim() === expected[i]
      )
    )
  )
    fail();
  const result = rows.slice(1).flatMap((row, i) => {
    if (row.length > 4) fail();
    const cells = Array.from({ length: 4 }, (_, column) => {
      const cell = row[column];
      if (cell == null) return "";
      if (typeof cell !== "string") return fail();
      if (
        cell.length > CELL_LIMITS[column] ||
        /[<>\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f]/.test(
          cell
        ) ||
        /^[=+@]/.test(cell.trim())
      )
        fail();
      return cell.trim();
    });
    if (cells.every(cell => !cell)) return [];
    if (!cells[0]) fail();
    return [
      {
        rowNumber: i + 2,
        company: cells[0],
        website: cells[1],
        action: cells[2],
        rates: cells[3],
      },
    ];
  });
  if (!result.length) fail();
  return result;
}
export async function parseAgentRatesSpreadsheet(
  raw: unknown
): Promise<AgentRateSourceRow[]> {
  try {
    const input = prepareAgentRatesImportInputSchema.parse(raw);
    if (input.source !== "upload") return fail();
    const bytes = Buffer.from(input.file.base64, "base64");
    if (
      !bytes.length ||
      bytes.length > AGENT_RATES_MAX_FILE_BYTES ||
      bytes.toString("base64") !== input.file.base64
    )
      fail();
    if (/\.csv$/i.test(input.file.fileName)) {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      return sourceRows(parseCsvRows(text));
    }
    validateAgentRatesZip(bytes);
    return sourceRows(
      await readSheet(bytes, 1, { worker: false, trim: false })
    );
  } catch {
    return fail();
  }
}
