import type { Item } from './layout.js';
import { profile, own } from './profile.js';
import type { Folder } from './walk.js';

/** What a tile probably is, and how sure the guess is, from 0 to 1. */
export interface Guess { label: string; confidence: number }
/**
 * A guess at what a tile holds. This one reads names only: the folder's, its
 * folders' and files', and their extensions. A real classifier can take its
 * place without the map or table changing.
 */
export type Guesser = (item: Item) => Guess | undefined;

/** Labels for things not worth keeping as they are. They draw dim and never count as worth a look. */
export const NOISE = new Set(['noise', 'app', 'installers']);
/** A guess sure enough, and about something worth a look: its timeline is bright, and it counts toward ★ on the folders above. */
export const notable = (guess?: Guess) => !!guess && !NOISE.has(guess.label) && guess.confidence >= 0.7;

// A folder's own name.
const NAMED: [RegExp, string, number][] = [
  [/\.photoslibrary$|^(iphoto|photos|aperture) library/i, 'photo-library', 0.97],
  [/\.lrlibrary$|\.lrdata$|lightroom/i, 'lightroom', 0.9],
  [/takeout/i, 'google-takeout', 0.95],
  [/^facebook([-_ ].*)?$/i, 'fb-takeout', 0.9],
  [/instagram/i, 'ig-export', 0.9],
  [/twitter|tweets/i, 'twitter-archive', 0.85],
  [/^dcim$/i, 'camera-dump', 0.95],
  [/^\d{3}[A-Z_]{5}$/, 'camera-dump', 0.95],
  [/\.mbox$|^mail$|^inbox$/i, 'mbox', 0.85],
  [/hangouts|chats?$|messages|whatsapp|imessage/i, 'chat-log', 0.8],
  [/journal|diary/i, 'diary', 0.85],
  [/thesis|dissertation/i, 'thesis', 0.85],
  [/school|homework|coursework|university|college|courses?$/i, 'coursework', 0.7],
  [/resume|^cv$|curriculum/i, 'cv', 0.8],
  [/^tax(es)?\b|receipts|invoices|bank|statements/i, 'finances', 0.75],
  [/screenshots?/i, 'screenshots', 0.85],
  [/wallpapers?/i, 'downloaded-img', 0.8],
  [/scans?$|scanned/i, 'scanned-docs', 0.7],
  [/itunes|^music$/i, 'media-library', 0.85],
  [/writing|notes|drafts/i, 'notes', 0.6],
  [/backups?/i, 'backup', 0.6],
  [/\.app$/i, 'app', 0.95],
  [/^(node_modules|\.git|\.cache|caches?|\.trash|tmp|temp|\.npm|\.cargo|vendor|deriveddata|\.spotlight-v100|\.fseventsd|\.documentrevisions-v100|__pycache__)$/i, 'noise', 0.9],
  [/^(applications|system)$/i, 'noise', 0.8],
  [/installers?/i, 'installers', 0.8],
  [/^(code|src|projects?|repos?|dev|sites)$/i, 'code', 0.6],
];
// Names inside it that give a folder away.
const INSIDE: [RegExp, string, number][] = [
  [/^(\.git|package\.json|gemfile|cargo\.toml|go\.mod|pyproject\.toml|requirements\.txt|pom\.xml|makefile)$/i, 'dev-project', 0.88],
  [/^dcim$/i, 'camera-card', 0.9],
  [/^archive_browser\.html$/i, 'google-takeout', 0.95],
  [/^(your_activity_across_facebook|messages_|profile_information)/i, 'fb-takeout', 0.9],
];
// What most of its files are, by extension.
const TYPES: [Set<string>, string][] = [
  [new Set(['jpg', 'jpeg', 'heic', 'png', 'gif', 'cr2', 'cr3', 'nef', 'arw', 'dng', 'raw', 'orf', 'raf', 'tif', 'tiff']), 'photos'],
  [new Set(['mov', 'mp4', 'm4v', 'avi', 'mts', 'mkv', '3gp']), 'videos'],
  [new Set(['mp3', 'm4a', 'aac', 'flac', 'wav', 'aiff', 'ogg']), 'music'],
  [new Set(['eml', 'emlx', 'mbox', 'msg']), 'mbox'],
  [new Set(['pdf']), 'pdfs'],
  [new Set(['doc', 'docx', 'pages', 'odt', 'rtf', 'txt', 'md', 'tex']), 'writing'],
  [new Set(['xls', 'xlsx', 'numbers', 'csv', 'ods']), 'spreadsheets'],
  [new Set(['js', 'ts', 'py', 'rb', 'c', 'h', 'cpp', 'java', 'go', 'rs', 'swift', 'php', 'cs']), 'code'],
  [new Set(['dmg', 'pkg', 'exe', 'msi', 'iso', 'zip']), 'installers'],
];

const memo = new WeakMap<Folder, Guess | null>();
function byNames(folder: Folder, files: boolean): Guess | undefined {
  if (!files) {
    for (const [pattern, label, confidence] of NAMED) if (pattern.test(folder.name)) return { label, confidence };
    const names = [...folder.children.map(c => c.name), ...folder.entries.map(([name]) => name)];
    for (const [pattern, label, confidence] of INSIDE) if (names.some(name => pattern.test(name))) return { label, confidence };
  }
  // By extension: the share of files that fit is how sure it is.
  const types = (files ? own(folder) : profile(folder)).types, total = [...types.values()].reduce((n, t) => n + t.files, 0);
  if (total < 3) return undefined;
  let best: Guess | undefined;
  for (const [extensions, label] of TYPES) {
    const share = [...types].filter(([type]) => extensions.has(type)).reduce((n, [, t]) => n + t.files, 0) / total;
    if (share >= 0.5 && share > (best?.confidence ?? 0)) best = { label, confidence: Math.min(0.95, Math.round(share * 100) / 100) };
  }
  return best ?? (total >= 20 ? { label: 'mixed', confidence: 0.3 } : undefined);
}

/** The guess this spike uses: rules on names and extensions, remembered per folder. */
export const guessByName: Guesser = item => {
  const folder = item.folder;
  if (item.type === 'file') {
    for (const [pattern, label, confidence] of NAMED) if (pattern.test(item.name.replace(/\.[^.]+$/, ''))) return { label, confidence: Math.round(confidence * 80) / 100 };
    const dot = item.name.lastIndexOf('.'), type = dot > 0 ? item.name.slice(dot + 1).toLowerCase() : '';
    const kind = TYPES.find(([extensions]) => extensions.has(type));
    return kind && { label: kind[1], confidence: 0.5 };
  }
  if (item.type === 'files') return byNames(folder, true);
  // A BagIt bag is a folder like any other, known by its declaration, as an export is known by its files.
  if (folder.entries.some(([name]) => name === 'bagit.txt')) return { label: 'bagit-bag', confidence: 1 };
  if (folder.kind === 'mount' || folder.kind === 'unreadable') return undefined;
  if (!memo.has(folder)) memo.set(folder, byNames(folder, false) ?? null);
  return memo.get(folder) ?? undefined;
};
