import { lstat, open } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { bytes, clean, count, date, plural, screen, type ScreenLine } from '../output/index.js';
import { itemName, itemPath, type Item } from './layout.js';
import { monthName, own, profile, type Profile } from './profile.js';
import type { Folder } from './walk.js';

const { fields, ink, note, section, title } = screen;
/** A line of the details: runs of text, each with its look. */
export type Line = ScreenLine;
/** The first lines of a text file, by its path from the tile. */
export interface Head { name: string; lines: string[] }

export const profileOf = (item: Item): Profile => item.type === 'file' ? { types: new Map(), months: new Map() } : item.type === 'files' ? own(item.folder) : profile(item.folder);

const LEVELS = '▁▂▃▄▅▆▇█';
const PARTS = '▏▎▍▌▋▊▉';

/**
 * The months that matter: first to last, less the outermost files on each
 * side, at most 1%, when leaving them out at least halves the span. A few
 * stray dates (a 1970 or 1984 clock) would otherwise squash the rest.
 */
export function span(months: Map<number, number>): { from: number; to: number } | undefined {
  const sorted = [...months].sort((a, b) => a[0] - b[0]), total = sorted.reduce((n, [, c]) => n + c, 0);
  if (!sorted.length) return undefined;
  const from = sorted[0][0], to = sorted.at(-1)![0], stray = Math.max(1, Math.floor(total * 0.01));
  const inner = (list: [number, number][]) => { let seen = 0; for (const [month, n] of list) { seen += n; if (seen > stray) return month; } return list.at(-1)![0]; };
  const [low, high] = [inner(sorted), inner([...sorted].reverse())];
  return low <= high && (high - low + 1) * 2 <= to - from + 1 ? { from: low, to: high } : { from, to };
}

/**
 * Files by month modified, as a sparkline `width` cells wide. A few stray
 * dates far from the rest (a 1970 or 1984 clock) would squash it, so the
 * outermost files on each side, at most 1%, are left out and counted when
 * that at least halves the span.
 */
export function sparkline(months: Map<number, number>, width: number) {
  const sorted = [...months].sort((a, b) => a[0] - b[0]);
  const range = span(months);
  if (!range || width < 1) return undefined;
  const { from, to } = range;
  const before = sorted.filter(([m]) => m < from).reduce((n, [, c]) => n + c, 0), after = sorted.filter(([m]) => m > to).reduce((n, [, c]) => n + c, 0);
  const length = to - from + 1, bins = Math.min(width, length), counts = new Array(bins).fill(0);
  for (const [month, n] of sorted) if (month >= from && month <= to) counts[Math.min(bins - 1, Math.floor((month - from) * bins / length))] += n;
  const most = Math.max(...counts), cell = Math.max(1, Math.min(4, Math.floor(width / bins)));
  // Square-root scale, so a quiet month still shows beside a busy one.
  const line = counts.map(n => (n ? LEVELS[Math.min(7, Math.max(0, Math.ceil(Math.sqrt(n / most) * 8) - 1))] : ' ').repeat(cell)).join('');
  const busiest = sorted.filter(([m]) => m >= from && m <= to).reduce((b, e) => e[1] > b[1] ? e : b);
  return { line, from, to, before, after, busiest };
}

/** A share as a bar `width` cells wide, in eighths. */
function bar(share: number, width: number): string {
  const eighths = Math.round(share * width * 8), full = Math.floor(eighths / 8), rest = eighths % 8;
  return ('█'.repeat(full) + (rest ? PARTS[rest - 1] : '')).padEnd(width);
}

const TEXTUAL = new Set(['txt', 'text', 'md', 'markdown', 'rst', 'org', 'csv', 'tsv', 'json', 'jsonl', 'ndjson', 'xml', 'html', 'htm', 'log', 'yml', 'yaml', 'ini', 'cfg', 'conf', 'toml',
  'eml', 'mbox', 'ics', 'vcf', 'srt', 'vtt', 'tex', 'bib', 'rtf', 'js', 'ts', 'py', 'rb', 'sh', 'c', 'h', 'cpp', 'swift', 'java', 'go', 'rs', 'sql', 'css', 'nfo', 'opml', 'plist', 'gpx', 'kml']);
const FIRST = /^(readme|read me|read_me|bag-info|about|index|notes|todo|description|license|changelog)(\..+)?$/i;
const textual = (name: string) => {
  const dot = name.lastIndexOf('.');
  return FIRST.test(name) || (dot > 0 ? TEXTUAL.has(name.slice(dot + 1).toLowerCase()) : !name.startsWith('.'));
};

/** The first lines of a file, if it reads as UTF-8 text. Only its first few KB are read. */
async function firstLines(path: string, lines: number, size = 2048): Promise<string[] | undefined> {
  let handle;
  try {
    handle = await open(path, 'r');
    const buffer = Buffer.alloc(size), { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const chunk = buffer.subarray(0, bytesRead);
    if (!bytesRead || chunk.includes(0)) return undefined;
    const text = new TextDecoder('utf-8').decode(chunk), bad = (text.slice(0, -4).match(/�/g) ?? []).length;
    if (bad > 2) return undefined;
    const kept = text.replace(/^﻿/, '').split(/\r?\n|\r/).map(line => line.replaceAll('\t', '  ').trimEnd());
    while (kept.length && !kept[0].trim()) kept.shift();
    return kept.slice(0, lines);
  } catch { return undefined; } finally { await handle?.close(); }
}

/**
 * A few text files that say what a tile holds: READMEs and notes first, then
 * the largest text files, nearest the top first. Nothing is written.
 */
/** When a file was made, if the disk keeps that. */
export async function created(path: string): Promise<number | undefined> {
  try { const at = (await lstat(path)).birthtimeMs; return at > 0 ? at : undefined; } catch { return undefined; }
}

export async function heads(item: Item, wanted = 4, lines = 5): Promise<Head[]> {
  if (item.type === 'file') {
    const text = await firstLines(itemPath(item), 200, 16384);
    return text ? [{ name: item.name, lines: text }] : [];
  }
  const base = item.folder.path, firsts: string[] = [], rest: string[] = [], queue: Folder[] = [item.folder];
  for (let looked = 0; queue.length && looked < 60 && firsts.length + rest.length < 24; looked++) {
    const folder = queue.shift()!;
    for (const [name] of folder.entries) {
      if (FIRST.test(name)) firsts.push(join(folder.path, name));
      else if (rest.length < 24 && textual(name)) rest.push(join(folder.path, name));
    }
    if (item.type === 'folder') queue.push(...folder.children.filter(child => child.kind === 'folder'));
    if (item.type === 'files') break;
  }
  const candidates = [...firsts, ...rest];
  const found: Head[] = [];
  for (const path of candidates) {
    if (found.length >= wanted) break;
    const text = await firstLines(path, lines);
    if (text) found.push({ name: relative(base, path), lines: text });
  }
  return found;
}

/** Text cut with … to fit `width` cells. */
export const fit = screen.fit;

/**
 * The preview of a tile, a line at a time: when its files were modified, its
 * types by share of bytes, and the start of a few text files. `head` takes the
 * place of its name, size, and folder at the top.
 */
export function previewLines(item: Item | undefined, read: Head[] | 'reading' | undefined, width: number, height: number, head?: Line[], text = true): Line[] {
  const out: Line[] = [...head ?? []];
  const say = (text: string) => out.push(...note(text, width));
  if (!item) return out;
  if (item.type === 'folder' && (item.folder.kind === 'mount' || item.folder.kind === 'unreadable')) {
    out.push([]);
    say(item.folder.kind === 'mount' ? 'Another drive. Survey it on its own.' : 'Can\'t read this folder.');
    return out;
  }
  if (item.type === 'file') {
    // One file: as much of it as fits.
    if (!head) out.push(title(itemName(item), width), ...fields([['size', bytes(item.size)], ['modified', date(new Date(item.minutes * 60000))]], width));
    out.push([], section('Text', width));
    if (read === 'reading' || read === undefined) say('Reading…');
    else if (!read.length) say('Not text. `o` opens it with its app.');
    else for (const text of read[0].lines) out.push([{ text: fit(clean(text), width), fg: ink.muted }]);
    return out.slice(0, height);
  }
  const { types, months } = profileOf(item);
  if (!head) out.push(title(itemName(item), width));
  out.push([]);

  // When its files were last changed, as a sparkline over the months, the first and last under it.
  const spark = sparkline(months, width);
  out.push(section('Modified', width, 'files by month'));
  if (!spark) say('No files');
  else {
    out.push([{ text: spark.line, fg: ink.text }]);
    const [first, last] = [monthName(spark.from), monthName(spark.to)];
    out.push([{ text: spark.from === spark.to ? first : `${first}${' '.repeat(Math.max(1, Math.min(width, spark.line.length) - first.length - last.length))}${last}`, fg: ink.muted }]);
    out.push(...fields([['busiest', `${monthName(spark.busiest[0])}, ${count(spark.busiest[1])} ${plural('files', spark.busiest[1])}`]], width));
    if (spark.before || spark.after) say([spark.before && `${count(spark.before)} earlier`, spark.after && `${count(spark.after)} later`].filter(Boolean).join(', ') + ', not shown');
  }
  out.push([]);

  // Its types as a table under the section's label, the columns named at the end of the rule.
  const rows = [...types].sort((a, b) => b[1].bytes - a[1].bytes), total = rows.reduce((n, [, t]) => n + t.bytes, 0) || 1;
  const shown = rows.slice(0, 8), names = shown.map(([type]) => type ? clean(type).toUpperCase() : 'none');
  const sizes = shown.map(([, t]) => bytes(t.bytes)), counts = shown.map(([, t]) => count(t.files));
  const sizeWidth = Math.max(4, ...sizes.map(s => s.length)), countWidth = Math.max(5, ...counts.map(s => s.length));
  const end = `share  ${'size'.padStart(sizeWidth)}  ${'files'.padStart(countWidth)}`, lead = width - end.length - 2;
  // The name and its bar share what's left, the bar at most 20 cells. Every row ends at the edge, under its column.
  const label = Math.min(8, Math.max(4, ...names.map(n => n.length))), barWidth = Math.min(20, lead - label - 1);
  out.push(section('Types', width, end));
  shown.forEach(([, t], i) => {
    const share = t.bytes / total, percent = `${Math.round(share * 100)}%`.padStart(5);
    // The bar right after the name; what's to spare goes before the numbers.
    const name = barWidth >= 4 ? fit(names[i], label).padEnd(label) : fit(names[i], lead).padEnd(lead), spare = ' '.repeat(Math.max(0, lead - label - 1 - barWidth));
    out.push([{ text: name, fg: ink.text }, ...(barWidth >= 4 ? [{ text: ` ${bar(share, barWidth)}${spare}`, fg: ink.muted }] : []),
      { text: `  ${percent}  ${sizes[i].padStart(sizeWidth)}  `, fg: ink.text }, { text: counts[i].padStart(countWidth), fg: ink.muted }]);
  });
  if (rows.length > shown.length) say(`+${count(rows.length - shown.length)} more ${plural('types', rows.length - shown.length)}`);
  // Where there's nothing to read from, as in Porter's map, the text is left off.
  if (!text) return out.slice(0, height);
  out.push([]);

  out.push(section('Text', width));
  if (read === 'reading' || read === undefined) say('Reading…');
  else if (!read.length) say('No text files here');
  else for (const head of read) {
    if (out.length >= height - 1) break;
    out.push([{ text: fit(clean(head.name), width), fg: ink.text }]);
    for (const text of head.lines) out.push([{ text: fit(`  ${clean(text)}`, width), fg: ink.muted }]);
  }
  return out.slice(0, height);
}
