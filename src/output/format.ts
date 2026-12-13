import { homedir } from 'node:os';
import { isAbsolute, relative, sep } from 'node:path';

const pad2 = (n: number) => String(n).padStart(2, '0');

const grouped = new Intl.NumberFormat('en-US');
/** A number grouped for reading: 1,240. One formatter, made once: `toLocaleString` makes a new one each call. */
export const count = (n: number) => grouped.format(n);

/** A duration the way a person says it: 40ms, 4.2s, 12s, 3m 07s, 1h 02m. */
export function duration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  if (s < 10) return `${s.toFixed(1)}s`;
  if (s < 60) return `${Math.round(s)}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${pad2(Math.floor(s % 60))}s`;
  return `${Math.floor(m / 60)}h ${pad2(m % 60)}m`;
}

/** A size in the units Finder shows, by thousands: 812 B, 4.2 MB, 107 GB. */
export function bytes(value: number | string): string {
  let n = Number(value);
  if (!Number.isFinite(n) || n < 0) return clean(value);
  const units = ['B', 'kB', 'MB', 'GB', 'TB', 'PB'];
  let i = 0;
  while (n >= 1000 && i < units.length - 1) {
    n /= 1000;
    i++;
  }
  return `${i > 0 && n < 10 ? n.toFixed(1) : Math.round(n)} ${units[i]}`;
}

/** A running clock: 0:07, 12:31, 1:02:09. */
export function clock(ms: number): string {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}:${pad2(m)}:${pad2(s % 60)}` : `${m}:${pad2(s % 60)}`;
}

/** `files` for many, `file` for one. */
export function plural(noun: string, n: number): string {
  if (n === 1) return noun.endsWith('ies') ? `${noun.slice(0, -3)}y` : noun.replace(/s$/, '');
  return noun;
}

/** A date in local time to the minute: what a person scanning rows needs. */
export const date = (d: Date) =>
  `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;

/** A local date, like 2026-07-15. */
export const day = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

/** How long ago, the way a person says it: just now, 4m ago, 3h ago, yesterday, 5 days ago, then the date. */
export function ago(then: Date, now = new Date()): string {
  const minutes = Math.floor((now.getTime() - then.getTime()) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 14) return days === 1 ? 'yesterday' : `${days} days ago`;
  return `on ${day(then)}`;
}

/** At most `width` characters, an ellipsis marking the cut. */
export const truncate = (text: string, width: number) =>
  text.length > width ? `${text.slice(0, Math.max(0, width - 1))}…` : text;

/**
 * A path at most `width` characters, cut in the middle: its first folder,
 * then as many of its last parts as fit, so it still says where it is and
 * the file it names, like `~/Archive/…/photos-2019`. Too narrow for that,
 * just the last part. Text that isn't a path is cut at the end.
 */
export function truncatePath(text: string, width: number): string {
  if (text.length <= width) return text;
  const slash = text.endsWith('/') ? '/' : '';
  const parts = text.slice(0, text.length - slash.length).split('/');
  if (parts.length < 4) return truncate(text, width);
  const head = `${parts.slice(0, 2).join('/')}/…/`;
  let tail = `${parts.at(-1)}${slash}`;
  if (head.length + tail.length > width) {
    return tail.length + 2 <= width ? `…/${tail}` : truncate(text, width);
  }
  for (const part of parts.slice(2, -1).reverse()) {
    if (head.length + part.length + 1 + tail.length > width) break;
    tail = `${part}/${tail}`;
  }
  return head + tail;
}

/**
 * Text from a folder, the catalog, or the filesystem, safe to print: control
 * characters show as `\x1b`-style escapes, so nothing in them can drive the
 * terminal. Tabs and newlines stay.
 */
export const clean = (value: unknown) =>
  String(value ?? '').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, c => `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`);

/** A path relative to here, unless that climbs out: for a line about what's happening, where here is plain. */
export function relativePath(path: string, from = process.cwd()): string {
  const shorter = relative(from, path);
  return !shorter || shorter.startsWith('..') || isAbsolute(shorter) ? tilde(path) : shorter;
}

/** A path as a person reads it: from `~` when it's in the home folder. */
export function tilde(path: string, home = homedir()): string {
  return home && (path === home || path.startsWith(home + sep)) ? `~${path.slice(home.length)}` : path;
}

/** Text with every path in the home folder written from `~`. */
export const tildes = (text: string, home = homedir()) => home ? text.replaceAll(home + sep, `~${sep}`) : text;

const SAFE = /^[\w@%+=:,./-]+$/;

/** An argument as a shell reads it, quoted only when it has to be. */
export const shellArg = (value: string) => SAFE.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;

/** A path to type in a command: from `~` when that needs no quotes, else whole, quoted if it must be. */
export function pathArg(path: string): string {
  const short = tilde(path);
  return short !== path && SAFE.test(short.slice(1)) ? short : shellArg(path);
}
