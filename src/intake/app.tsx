import { Box, render, useApp, useWindowSize } from 'ink';
import { useEffect, useMemo, useRef, useState } from 'react';
import { dirname, join, relative, resolve } from 'node:path';
import { ScreenRow, lookOf, useKeys } from '../output/ink.js';
import { bytes, clean, count, date, day, pathArg, plural, screen, tilde, truncatePath, type ScreenLine as Line, type Span } from '../output/index.js';
import { LABEL, type Choice } from '../survey/choices.js';
import { ACCESSIONED_TEXT, GLYPH, NOTE, PLAN_TEXT } from '../survey/layout.js';
import { openOutside } from '../survey/search.js';
import type { FingerprintProgress, Out } from './fingerprint.js';
import { within } from '../fs-util.js';
import type { Intake, Item } from './session.js';
import { opens, rowsOf, treeOf, type FolderNode, type Node, type TreeRow } from './tree.js';

const { ink, selection, fields, section, title, spans, cells, fit, clip } = screen;
const MARK_INK: Record<Choice, string> = { accession: PLAN_TEXT, unsure: ink.warning, ignore: ink.muted, 'dispose-later': ink.danger };
/** Text padded with spaces to `width` cells, or cut to it. */
const pad = (text: string, width: number) => { const cut = fit(text, width); return cut + ' '.repeat(Math.max(0, width - cells(cut))); };
const percent = (p?: FingerprintProgress) => !p ? 0 : p.totalBytes ? Math.floor(p.bytes / p.totalBytes * 100) : p.totalFiles ? Math.floor(p.files / p.totalFiles * 100) : 0;
const span = (oldest?: number, newest?: number) => oldest === undefined ? undefined : day(new Date(oldest)) === day(new Date(newest!)) ? day(new Date(oldest)) : `${day(new Date(oldest))} to ${day(new Date(newest!))}`;
const files = (n: number) => `${count(n)} ${plural('files', n)}`;
/** Why something's left out, said in a few words, and as one word for its row. */
const WHY: Record<string, [said: string, word: string]> = {
  ignore: ['marked ignore', 'ignore'], 'dispose-later': ['marked dispose later', 'dispose'], link: ['a link, not followed', 'link'],
  'another drive': ['another drive', 'drive'], 'not a file': ['not a file', 'not a file'], unreadable: ['can\'t be opened', 'can\'t open'],
};
const whyOf = (out: Out): [said: string, word: string] => {
  const [said, word] = WHY[out.reason] ?? [out.reason, out.reason];
  return [out.files ? `its folder's files are ${said}` : said, word];
};
/** What stopped a file being read, and what to do about it. */
const UNREAD: Record<string, [said: string, fix: string]> = {
  unreadable: ['It can\'t be opened.', 'Check its permissions, then press `r` to read it again.'],
  changed: ['It changed while it was read.', 'Press `r` to read it again once nothing is writing to it.'],
  'not downloaded': ['It\'s in iCloud and not downloaded, and reading it would download it.', 'Download it in Finder, then press `r` to read it.'],
};
const NOTHING_OPEN = new Set<string>();

/** Where a folder is, as a word for its row, and the color it's in. */
function stateOf(item: Item): { text: string; fg: string } {
  const ex = item.examined;
  switch (item.phase) {
    case 'waiting': return !item.available ? { text: 'unplugged', fg: ink.muted } : item.stale ? { text: 'again', fg: ink.muted } : { text: LABEL[item.mark], fg: MARK_INK[item.mark] };
    case 'fingerprinting': return { text: `${percent(item.progress)}%`, fg: ink.text };
    case 'examined': return ex?.read.unread.length ? { text: 'unread', fg: ink.danger } : ex?.held ? { text: ex.held.within ? 'held' : 'copy', fg: ink.text }
      : ex?.existing ? { text: ex.existing.number, fg: ink.text } : ex?.overlap.length ? { text: 'overlap', fg: ink.warning } : ex?.contains.length ? { text: 'contains', fg: ink.warning }
      : item.mark === 'unsure' ? { text: 'unsure', fg: ink.warning } : item.inside.some(inside => inside.mark === 'unsure') ? { text: 'has unsure', fg: ink.warning } : { text: 'ready', fg: ink.success };
    case 'accepted': return { text: item.available ? 'accepted' : 'unplugged', fg: item.available ? ink.text : ink.muted };
    case 'recording': return { text: `${percent(item.progress)}%`, fg: ink.text };
    case 'stuck': return { text: 'unread', fg: ink.danger };
    case 'failed': return { text: 'failed', fg: ink.danger };
    case 'done': {
      const outcome = item.outcome!;
      return outcome.kind === 'marked' ? { text: LABEL[outcome.choice], fg: ink.muted } : outcome.kind === 'held' || outcome.kind === 'copy' || outcome.kind === 'behind' ? { text: outcome.kind, fg: ink.muted } : { text: outcome.number, fg: ACCESSIONED_TEXT };
    }
  }
}

/** A folder's row in the list: a glyph, its name, its drive, its size, and where it is. */
function row(item: Item, selected: boolean, width: number): Line {
  const state = stateOf(item), wide = width >= 56;
  const size = item.examined?.bytes ?? item.bytes;
  const meta = `${wide ? `${pad(clean(item.drive), 10)}  ` : ''}${(size === null ? '' : bytes(size)).padStart(8)}  `;
  const glyph = item.phase === 'done' ? (item.outcome!.kind === 'marked' ? '·' : '✓') : GLYPH[item.mark];
  const name = pad(clean(item.name), Math.max(4, width - 2 - cells(meta) - 10 - 2));
  const bg = selected ? selection.focus : '', dim = !item.available && item.phase !== 'done';
  const fg = (color: string) => selected ? selection.text : dim ? ink.muted : color;
  return [
    { text: `${glyph} `, fg: fg(item.phase === 'done' ? ink.muted : MARK_INK[item.mark]), bg },
    { text: name, fg: fg(item.phase === 'done' ? ink.muted : ink.text), bg },
    { text: '  ', bg },
    { text: meta, fg: fg(ink.muted), bg },
    { text: pad(state.text, 10), fg: fg(state.fg), bg },
  ];
}

/** A bar `width` cells wide, filled to `share` percent. */
function bar(share: number, width: number): Span[] {
  const n = Math.round(width * Math.min(100, share) / 100);
  return [{ text: '━'.repeat(n), fg: ink.code }, { text: '─'.repeat(width - n), fg: ink.rule }, { text: ` ${share}%`, fg: ink.text }];
}

/** A label and a value that can't break between words, like a fingerprint: it goes on under itself, and isn't cut. */
function whole(label: string, value: string, d: number, column = 10): Line[] {
  const room = Math.max(8, d - column), lines: string[] = [];
  let line = '';
  for (const c of value) { if (cells(line + c) > room) { lines.push(line); line = ''; } line += c; }
  if (line) lines.push(line);
  return lines.map((part, i) => [{ text: (i ? '' : label).padEnd(column), fg: ink.muted }, { text: part, fg: ink.text }]);
}

/** The card for a folder: what it is, its fingerprints, how it compares with the catalog, and what's left out. */
function card(item: Item, d: number, intake: Intake): Line[] {
  const out: Line[] = [title(clean(item.name), d)], ex = item.examined, outcome = item.outcome;
  const said = outcome?.kind === 'marked' ? `${GLYPH[outcome.choice as Choice]} marked ${LABEL[outcome.choice]}` : outcome?.kind === 'held' ? `✓ already held in ${outcome.number}` : outcome?.kind === 'copy' ? `✓ a copy of ${outcome.number}` : outcome?.kind === 'behind' ? `✓ ${outcome.number}, as it was before`
    : outcome?.kind === 'unchanged' ? `✓ ${outcome.number}, unchanged` : outcome?.kind === 'updated' ? `✓ ${outcome.number}, updated` : outcome ? `✓ accessioned as ${outcome.number}`
    : item.phase === 'accepted' || item.phase === 'recording' ? `${GLYPH.accession} accepted` : `${GLYPH[item.mark]} ${LABEL[item.mark]}`;
  out.push([{ text: said, fg: outcome && outcome.kind !== 'marked' ? ACCESSIONED_TEXT : outcome ? ink.success : MARK_INK[item.mark], bold: true }, { text: `  marked ${day(new Date(item.markedAt))}`, fg: ink.muted }]);
  if (item.returned) out.push(...screen.note(`Not taken in yet. ${item.returned} Press \`enter\` to take it in anyway, or mark it.`, d, ink.warning));
  if (item.error) out.push(...screen.note(`Couldn't fingerprint it: ${clean(item.error)}`, d, ink.danger));
  out.push([], ...fields([
    ['path', [{ text: truncatePath(tilde(clean(item.path)), Math.max(10, d - 8)), fg: ink.text }]],
    ['drive', item.available ? clean(item.drive) : `${clean(item.drive)}, not plugged in`],
    ...(item.bytes !== null ? [['walked', `${bytes(item.bytes)}, ${files(item.files ?? 0)}`] as [string, string]] : []),
    ['note', item.note ? `${NOTE} ${clean(item.note)}` : spans('none. `n` adds one')],
  ], d));

  out.push([], section('Fingerprints', d));
  if (item.phase === 'fingerprinting' || item.phase === 'recording') {
    const p = item.progress;
    out.push(bar(percent(p), Math.max(4, d - 6)));
    if (p) out.push(...fields([['read', `${count(p.files)} of ${files(p.totalFiles)}, ${bytes(p.bytes)} of ${bytes(p.totalBytes)}`],
      ...(p.reading ? [['now', [{ text: truncatePath(clean(relative(item.path, p.reading)), Math.max(10, d - 8)), fg: ink.muted }]] as [string, Line]] : [])], d));
    else out.push(...screen.note('Listing its files.', d));
    if (item.phase === 'recording') out.push(...screen.note('It\'s accessioned once its files are read.', d));
    else if (item.listing) out.push(...screen.note('`→` shows its files while they\'re read.', d));
  } else if (!ex || item.stale) {
    const ahead = intake.pending.filter(other => other !== item && other.available).length;
    out.push(...screen.note(!item.available ? `Plug in ${clean(item.drive)} to fingerprint it.` : ahead ? `Waiting for ${count(ahead)} accepted ${plural('folders', ahead)}.`
      : item.stale ? 'Its marks changed, so it\'s fingerprinted again.' : 'Starting.', d));
  } else {
    out.push(...fields([
      ['contents', `${files(ex.files.length)}, ${bytes(ex.bytes)}`],
      ...(span(ex.oldest, ex.newest) ? [['dates', span(ex.oldest, ex.newest)!] as [string, string]] : []),
      ['read', ex.read.known ? `${count(ex.read.read.files)} now, ${count(ex.read.known)} read before` : `all ${files(ex.read.read.files)}`],
      ...(ex.listing.weeded.files ? [['weeded', `${files(ex.listing.weeded.files)} a computer made`] as [string, string]] : []),
    ], d));

    out.push([], section('Compared', d));
    const total = ex.files.length, lines: string[] = [];
    if (ex.existing) lines.push(ex.existing.tip === ex.tip ? `It's ${ex.existing.number} already, and its files haven't changed.`
      : ex.behind ? `It's a copy of ${ex.existing.number}, as it was before its files changed in another copy. Taking it in leaves ${ex.existing.number} as it is.`
      : `It's ${ex.existing.number} already. Its files changed, so taking it in gives it a new tip, and its other copies fall behind.`);
    if (ex.held && !ex.held.within) lines.push(`The same files as ${ex.held.number} ${clean(ex.held.name)}${ex.held.behind ? ', before it changed' : ''}. Taking it in records it as another copy.`);
    else if (ex.held) lines.push(`Already held in ${ex.held.number} ${clean(ex.held.name)}${ex.held.within ? `, as ${clean(ex.held.within)}` : ''}. Taking it in records it as held.`);
    for (const c of ex.contains) lines.push(`It holds ${c.number} whole, as ${clean(c.within)}.`);
    const shared = ex.held ? [] : ex.overlap;
    if (!lines.length && !shared.length) lines.push('No other accession has any of these files.');
    for (const text of lines) out.push(...screen.note(text, d, ink.text));
    // What it shares with each accession: how much, then the largest of the files, and where each is there when that's somewhere else.
    for (const o of shared.slice(0, 3)) {
      out.push(...screen.note(`${o.files === total ? 'All' : count(o.files)} of its ${files(total)} ${o.files === 1 && o.files !== total ? 'is' : 'are'} in ${o.number} ${clean(o.name)}, ${bytes(o.bytes)}.`, d, ink.text));
      const both = ex.files.filter(f => ex.holders.get(f.path)?.includes(o.number)).sort((x, y) => y.size - x.size || x.path.localeCompare(y.path));
      const shown = both.slice(0, 4).map(f => {
        const there = intake.holdingFile(f.sha256).find(h => h.number === o.number)?.path;
        return { name: truncatePath(clean(f.path), Math.max(8, Math.floor((d - 14) / 2))), size: bytes(f.size), as: there && there !== f.path ? `as ${clean(there)}` : '' };
      });
      const column = Math.max(...shown.map(f => cells(f.name)));
      for (const f of shown) {
        const lead = `  ${pad(f.name, column)}  ${f.size.padStart(8)}`;
        out.push(clip([{ text: `  ${pad(f.name, column)}`, fg: ink.text }, { text: `  ${f.size.padStart(8)}`, fg: ink.muted }, ...(f.as ? [{ text: `  ${truncatePath(f.as, Math.max(8, d - cells(lead) - 2))}`, fg: ink.muted }] : [])], d));
      }
      if (both.length > 4) out.push([{ text: `  and ${count(both.length - 4)} more`, fg: ink.muted }]);
    }
    if (shared.length > 3) out.push(...screen.note(`And in ${count(shared.length - 3)} more ${plural('accessions', shared.length - 3)}.`, d, ink.text));
    if (shared.length) out.push(...screen.note('`→` shows its files, with the accession each is in.', d));

    if (ex.read.unread.length) {
      out.push([], section('Not read', d, String(ex.read.unread.length)));
      for (const u of ex.read.unread.slice(0, 3)) out.push(clip([{ text: '✗ ', fg: ink.danger }, { text: clean(u.path), fg: ink.text }, { text: `  ${u.reason}`, fg: ink.muted }], d));
      if (ex.read.unread.length > 3) out.push([{ text: `and ${count(ex.read.unread.length - 3)} more`, fg: ink.muted }]);
      out.push(...screen.note('`l` leaves them out and takes it in. `r` reads them again once they\'re fixed.', d));
    }
  }
  // The accession this folder is a copy of, or would be: where its copies are, and how far it's got toward a remote.
  const of = outcome && 'number' in outcome && outcome.kind !== 'held' ? outcome.number : ex?.existing?.number ?? (ex?.held && !ex.held.within ? ex.held.number : undefined);
  const known = of ? intake.catalogued(of) : undefined;
  if (known) {
    out.push([], section(`Copies of ${known.number}`, d, String(known.copies.length)));
    for (const copy of known.copies) {
      const here = copy.kind === 'folder' && copy.location === item.path;
      const state = here ? 'this folder' : copy.availability === 'unplugged' ? 'not plugged in' : copy.availability === 'missing' ? 'missing' : copy.behind ? 'behind' : '';
      const lead = `${pad(copy.kind, 8)}${copy.kind === 'folder' ? `${pad(clean(copy.driveName), 10)}  ` : ''}`;
      out.push(clip([{ text: lead, fg: ink.muted }, { text: truncatePath(copy.kind === 'remote' ? clean(copy.location) : tilde(clean(copy.location)), Math.max(10, d - cells(lead) - (state ? cells(state) + 2 : 0))), fg: ink.text },
        ...(state ? [{ text: `  ${state}`, fg: here ? ink.muted : ink.warning }] : [])], d));
    }
    out.push(...screen.note(known.preserved === 'yes' ? 'Preserved: a remote has a checked copy.' : known.preserved === 'local' ? 'In Porter, waiting on a remote.'
      : `Not in Porter yet. \`vestry preserve ${known.number}\` puts it there.`, d));
  }
  const leftOut = item.listing?.leftOut ?? [];
  if (leftOut.length) {
    out.push([], section('Left out', d, String(leftOut.length)));
    const column = Math.min(24, Math.max(...leftOut.slice(0, 4).map(l => cells(clean(l.path)))) + 2);
    for (const l of leftOut.slice(0, 4)) out.push(clip([{ text: pad(clean(l.path), column), fg: ink.text }, { text: whyOf(l)[0], fg: ink.muted }], d));
    if (leftOut.length > 4) out.push([{ text: `and ${count(leftOut.length - 4)} more`, fg: ink.muted }]);
    out.push(...screen.note('`→` shows each in its folder, with what left it out and how to take it in.', d));
  }
  if (item.inside.length) {
    out.push([], section('Marked inside', d, String(item.inside.length)));
    for (const inside of item.inside.slice(0, 4)) out.push(clip([{ text: pad(LABEL[inside.mark], 11), fg: MARK_INK[inside.mark] }, { text: clean(relative(item.path, inside.path)), fg: ink.text }], d));
    out.push(...screen.note('Taking this folder in takes them in with it.', d));
  }
  return out;
}

/** What something in a folder's tree is to the accession, as a word: left out, weeded, unread, held by another accession, or marked. */
function treeState(node: Node, item: Item, intake: Intake, held: (hash: string) => string | undefined): { text: string; fg: string } {
  const mark = node.path ? intake.markAt(join(item.path, node.path))?.choice : undefined;
  return node.weeded ? { text: 'weeded', fg: ink.muted } : node.out ? { text: whyOf(node.out)[1], fg: ink.muted }
    : node.type === 'file' && node.unread ? { text: 'unread', fg: ink.danger }
    : node.type === 'folder' && node.unread ? { text: `${count(node.unread)} unread`, fg: ink.danger }
    : mark ? { text: mark === 'dispose-later' ? 'dispose' : LABEL[mark], fg: MARK_INK[mark] }
    : node.type === 'file' && node.holders ? { text: node.holders[0], fg: ink.warning }
    : node.type === 'folder' && node.hash && held(node.hash) ? { text: held(node.hash)!, fg: ink.warning }
    : { text: '', fg: ink.muted };
}
const sizeText = (node: Node) => node.out ? '' : bytes(node.type === 'file' ? node.size : node.bytes);

/** Lines of a folder's tree: the tree lines, the name, its size, and what it is to the accession, the columns as wide as what's shown needs. */
function treeLines(shown: TreeRow[], cursor: TreeRow | undefined, width: number, item: Item, intake: Intake, held: (hash: string) => string | undefined): Line[] {
  const states = shown.map(r => treeState(r.node, item, intake, held));
  const sizeWidth = Math.max(4, ...shown.map(r => cells(sizeText(r.node)))), stateWidth = Math.min(10, Math.max(0, ...states.map(s => cells(s.text))));
  return shown.map((tree, i) => {
    const { node } = tree, selected = tree === cursor, bg = selected ? selection.focus : '', state = states[i];
    // Rows deeper than there's room for show only their nearest levels, after …, so a name keeps a dozen cells.
    const levels = tree.lasts.slice(-Math.max(1, Math.floor((width - 2 - sizeWidth - (stateWidth && stateWidth + 2) - 2 - 12) / 3)));
    const lines = (levels.length < tree.lasts.length ? '…' : '') + levels.map((last, level) => level === levels.length - 1 ? (last ? '└─ ' : '├─ ') : (last ? '   ' : '│  ')).join('');
    const arrow = opens(node) ? (tree.open ? '▼ ' : '▶ ') : '  ';
    const quiet = !!(node.out || node.weeded);
    const room = Math.max(4, width - cells(lines + arrow) - 2 - sizeWidth - (stateWidth && stateWidth + 2));
    const fg = (color: string) => selected ? selection.text : color;
    return [
      { text: lines, fg: ink.faint, bg }, { text: arrow, fg: fg(ink.text), bg },
      { text: pad(clean(node.name), room), fg: fg(quiet ? ink.muted : ink.text), bg, bold: node.type === 'folder' && !quiet },
      { text: '  ', bg }, { text: sizeText(node).padStart(sizeWidth), fg: fg(ink.muted), bg },
      ...(stateWidth ? [{ text: '  ', bg }, { text: pad(state.text, stateWidth), fg: fg(state.fg), bg }] : []),
    ];
  });
}

/** Why something's left out or weeded, and the key that takes it in, if one can. */
function why(node: Node, item: Item, intake: Intake, d: number): Line[] {
  const out: Line[] = [], abs = join(item.path, node.path), name = clean(item.name);
  const say = (text: string, fg: string = ink.text) => out.push(...screen.note(text, d, fg));
  if (node.weeded) {
    say('A computer makes these on its own, like the .DS_Store files Finder leaves, so they\'re weeded without asking.');
    say('`1` marks it take in, to take it in anyway.', ink.muted);
    return out;
  }
  const o = node.out!;
  if (o.reason === 'ignore' || o.reason === 'dispose-later') {
    const mark = o.files ? intake.markAt(join(item.path, node.path.includes('/') ? node.path.slice(0, node.path.lastIndexOf('/')) : ''), true) : intake.markAt(abs);
    say(o.files ? `Its folder's files were marked ${LABEL[o.reason]} together${mark ? ` on ${day(new Date(mark.at))}` : ''}, as an older survey marked them, so it's left out.`
      : `It's been marked ${LABEL[o.reason]}${mark ? ` since ${day(new Date(mark.at))}` : ''}, so it's left out.`);
    if (mark?.note) say(`${NOTE} ${clean(mark.note)}`, ink.muted);
    say(!o.files && intake.clearingTakesIn(item.path, abs) ? `\`0\` clears the mark, so it's taken in with ${name}. \`1\` marks it take in, which takes it in too.`
      : '`1` marks it take in, so it\'s taken in.', ink.muted);
  } else if (o.reason === 'link') {
    // A link to something in the folder loses nothing: what it points to is taken in anyway.
    const inside = o.target !== undefined && within(resolve(dirname(abs), o.target), item.path);
    say(`It's a link${o.target ? ` to ${clean(o.target)}` : ''}. Links aren't followed, so the link itself isn't kept.`);
    say(inside ? `What it points to is in ${name}, so that's taken in anyway.` : `What it points to isn't in ${name}. To keep that, take it in on its own.`, ink.muted);
  } else if (o.reason === 'another drive') {
    say(`Another drive is mounted here, so its files aren't taken in with ${name}. Survey it on its own:`);
    out.push(screen.command(`vestry survey ${pathArg(abs)}`, d));
  } else if (o.reason === 'not a file') {
    say('It\'s not a regular file but something like a socket or a device, so it has no bytes to keep.');
  } else if (o.reason === 'unreadable') {
    say('It couldn\'t be opened, so nothing in it could be listed.');
    say('Check its permissions, then press `r` to fingerprint it again.', ink.muted);
  } else say(clean(o.reason));
  return out;
}

/** What's selected in a folder's tree: whether it's taken in, its fingerprint, and where else the same bytes are. */
function details(node: Node, item: Item, d: number, intake: Intake, same: Map<string, string[]>): Line[] {
  const out: Line[] = [title(clean(node.name), d)], abs = join(item.path, node.path), mark = intake.markAt(abs);
  const status: Span = node.weeded ? { text: '· weeded', fg: ink.muted } : node.out ? { text: `· left out: ${whyOf(node.out)[0]}`, fg: ink.muted }
    : node.type === 'file' && node.unread ? { text: '✗ couldn\'t be read', fg: ink.danger }
    : node.type === 'file' && !node.sha256 ? { text: '… not fingerprinted yet', fg: ink.muted }
    : node.type === 'file' ? { text: '✓ fingerprinted', fg: ink.success }
    : { text: `${files(node.files)} taken in`, fg: ink.text };
  out.push([status, ...(mark?.choice && !node.out ? [{ text: `  marked ${LABEL[mark.choice]}`, fg: MARK_INK[mark.choice] }] : [])]);
  out.push([], ...fields([
    ['path', [{ text: truncatePath(clean(node.path) + (node.type === 'folder' ? '/' : ''), Math.max(10, d - 10)), fg: ink.text }]],
    ...(node.type === 'file' && !node.out ? [['size', bytes(node.size)] as [string, string]] : []),
    ...(node.type === 'file' && node.modified !== undefined ? [['modified', date(new Date(node.modified))] as [string, string]] : []),
    ...(node.type === 'folder' && !node.out && !node.weeded ? [
      ['contents', `${files(node.files)}, ${bytes(node.bytes)}`] as [string, string],
      ...(span(node.oldest, node.newest) ? [['dates', span(node.oldest, node.newest)!] as [string, string]] : []),
      ...(node.unread ? [['unread', files(node.unread)] as [string, string]] : []),
      ...(node.leftOut ? [['left out', count(node.leftOut)] as [string, string]] : []),
    ] : []),
    ...(mark?.note ? [['note', `${NOTE} ${clean(mark.note)}`] as [string, string]] : []),
  ], d));
  if (node.type === 'file' && node.sha256) out.push(...whole('sha256', node.sha256, d));

  if (node.out || node.weeded) { out.push([], section('Why', d), ...why(node, item, intake, d)); return out; }
  if (node.type === 'file' && node.unread) {
    const [said, fix] = UNREAD[node.unread] ?? [node.unread, ''];
    out.push([], section('Why', d), ...screen.note(said, d, ink.text), ...screen.note(`${fix} \`l\` leaves out what couldn't be read and takes the rest in.`, d));
    return out;
  }
  const own = item.outcome?.kind === 'accessioned' || item.outcome?.kind === 'updated' ? item.outcome.number : undefined;
  if (node.type === 'file' && node.sha256) {
    const elsewhere = intake.holdingFile(node.sha256).filter(h => h.number !== own);
    if (elsewhere.length) {
      out.push([], section('Also in', d, String(elsewhere.length)));
      for (const h of elsewhere) out.push(clip([{ text: `${h.number} `, fg: ink.text }, { text: `${clean(h.name)}  `, fg: ink.muted }, { text: clean(h.path), fg: ink.text }], d));
    }
    const twins = (same.get(node.sha256) ?? []).filter(path => path !== node.path);
    if (twins.length) {
      out.push([], section('Same bytes here', d, String(twins.length)));
      for (const path of twins.slice(0, 4)) out.push(clip([{ text: clean(path), fg: ink.text }], d));
      if (twins.length > 4) out.push([{ text: `and ${count(twins.length - 4)} more`, fg: ink.muted }]);
    }
  }
  if (node.type === 'folder') {
    const holders = node.hash ? intake.holdingFolder(node.hash).filter(h => h.number !== own) : [];
    const lines = [
      ...holders.slice(0, 2).map(h => h.within ? `It's in ${h.number} ${clean(h.name)} whole, as ${clean(h.within)}.` : `It's the same as ${h.number} ${clean(h.name)}.`),
      ...(node.shared && !holders.length ? [`${node.shared === node.files ? 'All' : count(node.shared)} of its ${files(node.files)} ${node.shared === 1 && node.files !== 1 ? 'is' : 'are'} in other accessions.`] : []),
    ];
    if (lines.length) { out.push([], section('Compared', d)); for (const text of lines) out.push(...screen.note(text, d, ink.text)); }
  }
  return out;
}

/** What `A` would do: which folders it accessions now, and which once they're fingerprinted. */
function confirmAll(clear: Item[], d: number): Line[] {
  const now = clear.filter(item => item.examined && !item.stale), later = clear.filter(item => !now.includes(item));
  const out: Line[] = [title(`Accession ${count(clear.length)} ${plural('folders', clear.length)}`, d)];
  out.push(...screen.note('Each is marked take in, with nothing to decide.', d), []);
  const list = (items: Item[]) => {
    for (const item of items.slice(0, 8)) {
      const size = item.examined?.bytes ?? item.bytes;
      out.push(clip([{ text: pad(clean(item.name), Math.max(4, d - 10)), fg: ink.text }, { text: (size === null ? '' : bytes(size)).padStart(10), fg: ink.muted }], d));
    }
    if (items.length > 8) out.push([{ text: `and ${count(items.length - 8)} more`, fg: ink.muted }]);
  };
  if (now.length) {
    out.push(section('Fingerprinted', d, String(now.length)));
    list(now);
    out.push(...screen.note('These are accessioned now.', d), []);
  }
  if (later.length) {
    out.push(section('Not fingerprinted yet', d, String(later.length)));
    list(later);
    out.push(...screen.note('These are accessioned once they\'re fingerprinted.', d), []);
  }
  out.push(...screen.note('One that shares files with an accession, even one accessioned here, isn\'t accessioned. It stays in Waiting for you to decide.', d));
  return out;
}

const FOLDER_KEYS: [string, string][] = [['↑↓', 'move'], ['enter', 'accession'], ['→', 'files'], ['A', 'accession all ready'], ['2', 'unsure'], ['3', 'ignore'], ['4', 'dispose later'],
  ['n', 'note'], ['r', 'fingerprint again'], ['o', 'open'], ['O', 'show in Finder'], ['q', 'quit']];
const FILE_KEYS: [string, string][] = [['↑↓', 'move'], ['←→', 'close/open'], ['esc', 'folders'], ['1', 'take in'], ['2', 'unsure'], ['3', 'ignore'], ['4', 'dispose later'], ['0', 'clear'],
  ['n', 'note'], ['r', 'fingerprint again'], ['o', 'open'], ['O', 'show in Finder'], ['q', 'quit']];
const CHOICE_KEYS: Record<string, Choice | null> = { 1: 'accession', 2: 'unsure', 3: 'ignore', 4: 'dispose-later', 0: null };

/** Where you are in a folder's tree: which folders are open, and the row the cursor's on. */
interface Place { expanded: Set<string>; cursor: string }

function App({ intake }: { intake: Intake }) {
  const { exit } = useApp();
  const { columns: screenWidth, rows: screenHeight } = useWindowSize();
  const [, setVersion] = useState(0);
  const [cursor, setCursor] = useState(() => intake.items[0]?.path);
  const [focus, setFocus] = useState<'folders' | 'files'>('folders');
  const [places, setPlaces] = useState(() => new Map<string, Place>());
  const [message, setMessage] = useState<string>();
  const [confirm, setConfirm] = useState<{ text: string; yes: () => void; quits?: boolean; pane?: Line[] }>();
  const [note, setNote] = useState<{ path: string; text: string }>();
  const scroll = useRef(0), treeScroll = useRef(0);
  useEffect(() => intake.watch(() => setVersion(v => v + 1)), [intake]);
  useEffect(() => { if (!message) return; const timer = setTimeout(() => setMessage(undefined), 3000); return () => clearTimeout(timer); }, [message]);
  useEffect(() => { if (cursor) intake.select(cursor); }, [cursor, intake]);

  // Waiting first, plugged-in drives and recent marks at the top; then what's done, in the order it was.
  const waiting = intake.items.filter(item => item.phase !== 'done').sort((a, b) => Number(b.available) - Number(a.available) || b.markedAt.localeCompare(a.markedAt) || a.path.localeCompare(b.path));
  const done = intake.items.filter(item => item.phase === 'done').sort((a, b) => (a.doneAt ?? 0) - (b.doneAt ?? 0));
  const order = [...waiting, ...done], at = Math.max(0, order.findIndex(item => item.path === cursor)), item = order[at] as Item | undefined;

  // The selected folder's tree, built again when it's listed, fingerprinted, or compared again.
  const listing = item?.listing, examined = item?.examined, holders = examined?.holders;
  const tree = useMemo(() => item && listing ? treeOf(item.name, listing, examined) : undefined, [item?.path, listing, examined, holders, intake.recorded]);
  // Files in it with the same bytes, by fingerprint.
  const same = useMemo(() => {
    const by = new Map<string, string[]>();
    for (const f of examined?.files ?? []) by.set(f.sha256, [...by.get(f.sha256) ?? [], f.path]);
    return by;
  }, [examined]);
  // The accession that holds a folder in it whole, looked up once for each folder shown.
  const heldFolders = useMemo(() => new Map<string, string | undefined>(), [tree, intake.recorded]);
  const own = item?.outcome?.kind === 'accessioned' ? item.outcome.number : undefined;
  const held = (hash: string) => {
    if (!heldFolders.has(hash)) heldFolders.set(hash, intake.holdingFolder(hash).find(h => h.number !== own)?.number);
    return heldFolders.get(hash);
  };
  const place: Place = (item && places.get(item.path)) ?? { expanded: NOTHING_OPEN, cursor: '' };
  const treeRows = useMemo(() => tree ? rowsOf(tree, place.expanded) : [], [tree, place.expanded]);
  const treeAt = Math.max(0, treeRows.findIndex(r => r.node.path === place.cursor)), treeRow = treeRows[treeAt] as TreeRow | undefined;
  const inFiles = focus === 'files' && !!item;

  // Side by side when there's room, the list or the tree on the left; narrower, the card goes under it.
  const width = Math.max(0, screenWidth - 1), rows = Math.max(0, screenHeight - 3), beside = width >= 72;
  const listWidth = beside ? Math.min(inFiles ? 72 : 64, Math.max(34, Math.floor(width * (inFiles ? 0.5 : 0.42)))) : width;
  const d = beside ? width - listWidth - 2 : width;
  const height = beside ? rows : Math.max(3, Math.min((inFiles ? treeRows.length : order.length + 3), Math.floor(rows / 2)));

  const say = (text: string) => setMessage(text);
  const move = (by: number) => { const next = order[Math.max(0, Math.min(order.length - 1, at + by))]; if (next) setCursor(next.path); };
  const act = (work: Promise<void>, text: string) => { work.then(() => say(text), (error: Error) => say(`Couldn't save that: ${error.message}`)); };
  const placeIt = (change: (p: Place) => Place) => { if (item) setPlaces(all => new Map(all).set(item.path, change(all.get(item.path) ?? place))); };
  const step = (by: number) => { const next = treeRows[Math.max(0, Math.min(treeRows.length - 1, treeAt + by))]; if (next) placeIt(p => ({ ...p, cursor: next.node.path })); };
  const toggle = (target: TreeRow, open: boolean) => {
    if (!opens(target.node) || target.depth === 0) return;
    placeIt(p => { const expanded = new Set(p.expanded); if (open) expanded.add(target.node.path); else expanded.delete(target.node.path); return { ...p, expanded }; });
  };
  const parent = () => {
    if (!treeRow?.depth) return setFocus('folders');
    for (let i = treeAt - 1; i >= 0; i--) if (treeRows[i].depth < treeRow.depth) return placeIt(p => ({ ...p, cursor: treeRows[i].node.path }));
  };
  const intoFiles = () => {
    if (!item) return;
    if (!tree) return say(!item.available ? `Plug in ${clean(item.drive)} to see its files.` : 'Its files show once it\'s listed. It won\'t be long.');
    setFocus('files');
  };

  useKeys((input, key) => {
    const quit = input === 'q' || key.ctrl && input === 'c';
    if (note !== undefined) {
      if (key.return) { const text = note.text.trim(); setNote(undefined); act(intake.note(note.path, text || null), text ? 'Note saved' : 'Note cleared'); }
      else if (key.escape) setNote(undefined);
      else if (key.backspace || key.delete) setNote({ ...note, text: [...note.text].slice(0, -1).join('') });
      else if (input && !key.ctrl && !key.meta) setNote({ ...note, text: note.text + input.replace(/[\x00-\x1f\x7f-\x9f]/g, '') });
      return;
    }
    if (confirm) {
      if (confirm.quits ? quit : key.return || input === 'y') { setConfirm(undefined); confirm.yes(); }
      else if (key.escape || input === 'n') setConfirm(undefined);
      return;
    }
    if (quit) {
      const pending = intake.pending.length;
      if (!pending) return exit();
      return setConfirm({ text: `${count(pending)} accepted ${plural('folders', pending)} ${pending === 1 ? 'isn\'t recorded yet. It waits' : 'aren\'t recorded yet. They wait'} for next time.`, yes: exit, quits: true });
    }
    if (input === 'A') {
      const clear = intake.clear();
      if (!clear.length) return say('Nothing is ready to take in. Each folder left needs a look.');
      return setConfirm({ text: `Accession ${count(clear.length)} ${plural('folders', clear.length)}?`, pane: confirmAll(clear, d),
        yes: () => { setFocus('folders'); for (const each of clear) void intake.accept(each.path, { unseen: true }); say(`Accepted ${count(clear.length)} ${plural('folders', clear.length)}`); } });
    }
    if (!item) return;
    const node = inFiles ? treeRow?.node : undefined, target = node?.path ? join(item.path, node.path) : item.path;
    if (input === 'o' || input === 'O') return void openOutside(target, input === 'O').then(() => say(`${input === 'O' ? 'Showing' : 'Opening'} ${tilde(clean(target))}`), (error: Error) => say(`Couldn't open it: ${error.message}`));
    if (input === 'n') return setNote({ path: target, text: intake.markAt(target)?.note ?? '' });

    if (inFiles) {
      if (key.upArrow) return step(-1);
      if (key.downArrow) return step(1);
      if (key.pageUp) return step(-(height - 2));
      if (key.pageDown) return step(height - 2);
      if (key.tab || key.escape || key.backspace || key.delete) return setFocus('folders');
      if (key.rightArrow && treeRow) return treeRow.open ? step(1) : toggle(treeRow, true);
      if (key.leftArrow && treeRow) return treeRow.depth && treeRow.open ? toggle(treeRow, false) : parent();
      if (key.return && treeRow) {
        if (!opens(treeRow.node)) return say(treeRow.node.type === 'file' ? '`o` opens it with its app. `O` shows it in Finder.' : 'There\'s nothing in it to show.');
        if (treeRow.depth === 0) return step(1);
        toggle(treeRow, true);
        return placeIt(p => ({ ...p, cursor: (treeRow.node as FolderNode).children[0].path }));
      }
      if (input in CHOICE_KEYS && node?.path) {
        if (item.phase === 'done') return say('That one\'s done.');
        const choice = CHOICE_KEYS[input], name = clean(node.name);
        return act(intake.markInside(item.path, target, choice), `${choice ? `Marked ${name} ${LABEL[choice]}` : `Cleared the mark on ${name}`}. Fingerprinting ${clean(item.name)} again.`);
      }
      // On the folder itself, the marks are the folder's, as they are in the list.
      if (input === '0') return say('That\'s the folder itself. `2`, `3`, or `4` marks it otherwise.');
    } else {
      if (key.upArrow) return move(-1);
      if (key.downArrow) return move(1);
      if (key.pageUp) return move(-(height - 2));
      if (key.pageDown) return move(height - 2);
      if (key.rightArrow || key.tab) return intoFiles();
    }
    if (input === 'r') {
      if (item.phase === 'done') return say('That one\'s done.');
      intake.again(item.path);
      return say(`Fingerprinting ${clean(item.name)} again. Only files that changed are read.`);
    }
    if (item.phase === 'done') { if (key.return || ['1', '2', '3', '4', 'l'].includes(input)) say('That one\'s done.'); return; }
    // Once a folder's decided, the cursor goes on to the next one waiting, so it doesn't follow the folder down to what's done.
    const onward = () => { setFocus('folders'); const i = waiting.indexOf(item), next = waiting[i + 1] ?? waiting[i - 1]; if (i >= 0 && next) setCursor(next.path); };
    if (key.return || input === '1') { onward(); return act(intake.accept(item.path), item.available ? `Accepted ${clean(item.name)}` : `Accepted. It's taken in once ${clean(item.drive)} is plugged in.`); }
    if (input === 'l') {
      if (!item.examined) return say('It hasn\'t been fingerprinted yet.');
      if (!item.examined.read.unread.length) return say('Every file in it was read.');
      onward();
      return act(intake.accept(item.path, { leaveOut: true }), `Accepted ${clean(item.name)}, leaving out what couldn't be read`);
    }
    if (input === '2') { setFocus('folders'); return item.mark === 'unsure' && !['accepted', 'stuck'].includes(item.phase) ? say('It\'s unsure already') : act(intake.mark(item.path, 'unsure'), 'Marked unsure. It stays here.'); }
    if (input === '3') { onward(); return act(intake.mark(item.path, 'ignore'), `Marked ${clean(item.name)} ignore`); }
    if (input === '4') { onward(); return act(intake.mark(item.path, 'dispose-later'), `Marked ${clean(item.name)} dispose later`); }
  });

  if (screenWidth < 40 || screenHeight < 12) return <ScreenRow pieces={[{ text: 'Make the terminal at least 40 columns by 12 rows.' }]} look="small" />;

  // The left pane: in the folders, what's waiting, then what's done, each under its label; in a folder, its tree. The cursor's kept in view.
  let left: Line[];
  if (inFiles) {
    const keep = treeAt < treeScroll.current ? treeAt : treeAt >= treeScroll.current + height ? treeAt - height + 1 : treeScroll.current;
    treeScroll.current = Math.max(0, Math.min(keep, Math.max(0, treeRows.length - height)));
    left = tree ? treeLines(treeRows.slice(treeScroll.current, treeScroll.current + height), treeRow, listWidth, item, intake, held) : [[{ text: 'Listing its files.', fg: ink.muted }]];
  } else {
    const lines: { line: Line; path?: string }[] = [{ line: section('Waiting', listWidth, String(waiting.length)) }];
    for (const each of waiting) lines.push({ line: row(each, each === item, listWidth), path: each.path });
    if (!waiting.length) lines.push({ line: [{ text: 'Nothing left to decide.', fg: ink.muted }] });
    if (done.length) {
      lines.push({ line: [] }, { line: section('Done', listWidth, String(done.length)) });
      for (const each of done) lines.push({ line: row(each, each === item, listWidth), path: each.path });
    }
    const selectedLine = Math.max(0, lines.findIndex(l => l.path === item?.path));
    scroll.current = selectedLine < scroll.current + 1 ? Math.max(0, selectedLine - 1) : selectedLine >= scroll.current + height ? selectedLine - height + 1 : scroll.current;
    left = lines.slice(scroll.current, scroll.current + height).map(l => l.line);
  }
  // The right pane: what `A` would do, or what's selected in the folder's tree, or the folder's card.
  const node = inFiles ? treeRow?.node : undefined;
  const pane = confirm?.pane ?? (!item ? [] : node?.path ? details(node, item, d, intake, same) : card(item, d, intake));

  // The top: the title, then what's going on, values bright and what they are muted.
  const working = intake.working, unplugged = waiting.filter(each => !each.available).length;
  const stats: Line = [
    { text: count(waiting.length), fg: ink.text }, { text: ' waiting  ', fg: ink.muted },
    ...(unplugged ? [{ text: count(unplugged), fg: ink.text }, { text: ' unplugged  ', fg: ink.muted }] : []),
    { text: count(done.length), fg: ink.text }, { text: ' done', fg: ink.muted },
    ...(working ? [{ text: `  ${working.phase === 'recording' ? 'recording' : 'fingerprinting'} `, fg: ink.muted }, { text: fit(clean(working.name), 24), fg: ink.text }, { text: ` ${percent(working.progress)}%`, fg: ink.text }] : []),
  ];
  const head: Line = [{ text: 'Intake', fg: ink.strong, bold: true }, ...(inFiles && item ? [{ text: '  ' }, { text: fit(clean(item.name), Math.max(4, Math.floor(width / 3))), fg: ink.text }] : [])];
  const statsWidth = screen.lineCells(stats), headWidth = screen.lineCells(head);
  const top: Line = [...head, { text: ' '.repeat(Math.max(2, width - headWidth - statsWidth)) }, ...clip(stats, Math.max(0, width - headWidth - 2))];
  const caret: Span = { text: ' ', bg: ink.text };
  const unread = !!item?.examined?.read.unread.length && item.phase !== 'done';
  const keys = inFiles ? FILE_KEYS : unread ? [...FOLDER_KEYS.slice(0, 2), ['l', 'leave out unread'] as [string, string], ...FOLDER_KEYS.slice(2)] : FOLDER_KEYS;
  const bottom: Line = note !== undefined ? [{ text: `${NOTE} `, fg: ink.muted }, { text: note.text, fg: ink.text }, caret, { text: '   ' }, ...screen.keys([['enter', 'saves'], ['esc', 'cancels']], width)]
    : confirm ? clip([{ text: confirm.text, fg: ink.text }, { text: '  ' }, ...screen.keys(confirm.quits ? [['q', 'quit'], ['esc', 'stay']] : [['enter', 'yes'], ['esc', 'no']], width)], width)
    : message ? clip(spans(message, ink.text), width)
    : screen.keys(keys, width);

  return (
    <Box flexDirection="column">
      <ScreenRow pieces={top} look={lookOf(top)} />
      {Array.from({ length: rows }, (_, y) => {
        const pieces: Span[] = beside ? [...clip(left[y] ?? [], listWidth), { text: ' '.repeat(Math.max(0, listWidth - screen.lineCells(clip(left[y] ?? [], listWidth)))) }, { text: '│', fg: ink.rule }, { text: ' ' }, ...clip(pane[y] ?? [], d)]
          : y < height ? clip(left[y] ?? [], width) : y === height ? [{ text: '─'.repeat(width), fg: ink.rule }] : clip(pane[y - height - 1] ?? [], width);
        return <ScreenRow key={y} pieces={pieces} look={lookOf(pieces)} />;
      })}
      <ScreenRow pieces={bottom} look={lookOf(bottom)} />
    </Box>
  );
}

/** Show intake on stderr's terminal until q, on the alternate screen, so the shell comes back as it was. */
export async function work(intake: Intake): Promise<void> {
  const app = render(<App intake={intake} />, { stdout: process.stderr, stdin: process.stdin, exitOnCtrlC: false, patchConsole: false, alternateScreen: true, incrementalRendering: true, maxFps: 30 });
  await app.waitUntilExit();
}
