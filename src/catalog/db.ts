import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import type { Drive } from './drives.js';

/** A file's fingerprint as it was when read: its size and modified time then, and the SHA-256 of its bytes. */
export interface Fingerprint { size: number; mtimeNs: string; sha256: string }
/** A file in an accession: where it is inside, its size and fingerprint, and when it was modified, in ms. */
export interface ListedFile { path: string; size: number; sha256: string; modified: number }
/** A folder in an accession, `''` for the accession itself, with the hash of everything in it. */
export interface ListedFolder { path: string; hash: string; files: number; bytes: number }
/** A file left out of an accession, and why. */
export interface LeftOut { path: string; reason: string }
/** An accession that holds some of the same files: how many, and their bytes. */
export interface Sharing { number: string; name: string; files: number; bytes: number }

/**
 * An accession: a set of files taken into the catalog. Its number stays the
 * same when its files change; its tip names what they were when last
 * fingerprinted. Where the files are is its copies' to say. `drive`, `path`,
 * and `location` are those of one folder copy, for a place to name: one that
 * matches the tip if any does, the first recorded otherwise.
 */
export interface Accession {
  number: string; tip: string;
  drive: string; driveName: string; path: string; location: string;
  name: string; title?: string; description?: string;
  files: number; bytes: number; oldest?: number; newest?: number;
  accessionedAt: string; updatedAt: string;
}
/**
 * A place an accession's files are. A `folder` is on a drive, at `path` from
 * its mount, and was last seen at `location`. A `porter` copy is in the Porter
 * store whose folder is `location`, listed by the blob `manifest` names. A
 * `remote` copy is on the remote named `path`, sent there from the Porter
 * store whose folder is `drive`. `tip` is what the copy was last found to
 * hold, which is behind the accession's once its files change elsewhere.
 */
export interface Copy {
  id: number; number: string; kind: 'folder' | 'porter' | 'remote';
  drive: string; driveName: string; path: string; location: string;
  tip: string; manifest?: string; addedAt: string;
  /** When it was last compared with its tip, whether every byte was read or only names and sizes, and what was found. */
  verifiedAt?: string; depth?: 'quick' | 'full'; state?: string;
}
/** A folder found to be already held by an accession, at `within` inside it. */
export interface Held { drive: string; path: string; location: string; hash: string; number: string; within: string; at: string }
/**
 * A BagIt bag in a tip, at `path` (`''` for the accession itself), and what
 * its SHA-256 manifest says of the files' fingerprints: all match
 * (`complete`), some differ (`damaged`), some are missing (`incomplete`),
 * its files are in data.zip (`packed`), or it has no SHA-256 manifest
 * (`unchecked`). Files are named from the bag.
 */
export interface Bag {
  path: string; status: 'complete' | 'damaged' | 'incomplete' | 'packed' | 'unchecked';
  /** The files its manifest lists; those whose fingerprints match; differ; aren't in the accession; and payload files it doesn't list. */
  files: number; matched: number; mismatched: number; missing: number; unlisted: number;
  /** A few of the files that aren't as the manifest says, and how. */
  examples: { path: string; reason: 'mismatched' | 'missing' | 'unlisted' }[];
}
/** What reading an accession's files again found: a problem for each file that wasn't as fingerprinted. */
export interface Check { number: string; tip: string; at: string; files: number; bytes: number; problems: { path: string; reason: string }[] }
/** What Chronicle counted in an accession, by reader. */
export interface Counted { number: string; tip: string; at: string; chronicle: string; readers: unknown[] }

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS drives (id TEXT PRIMARY KEY, name TEXT NOT NULL, mount TEXT NOT NULL, kind TEXT NOT NULL, seen_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS fingerprints (
  drive TEXT NOT NULL, path TEXT NOT NULL, size INTEGER NOT NULL, mtime_ns TEXT NOT NULL, sha256 TEXT NOT NULL, at TEXT NOT NULL,
  PRIMARY KEY (drive, path)
);
CREATE TABLE IF NOT EXISTS tips (tip TEXT PRIMARY KEY, files INTEGER NOT NULL, bytes INTEGER NOT NULL, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tip_files (tip TEXT NOT NULL, path TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL, modified INTEGER NOT NULL, PRIMARY KEY (tip, path));
CREATE INDEX IF NOT EXISTS tip_files_sha256 ON tip_files (sha256);
CREATE TABLE IF NOT EXISTS tip_folders (tip TEXT NOT NULL, path TEXT NOT NULL, hash TEXT NOT NULL, files INTEGER NOT NULL, bytes INTEGER NOT NULL, PRIMARY KEY (tip, path));
CREATE INDEX IF NOT EXISTS tip_folders_hash ON tip_folders (hash);
CREATE TABLE IF NOT EXISTS accessions (
  number TEXT PRIMARY KEY, tip TEXT NOT NULL REFERENCES tips (tip),
  name TEXT NOT NULL, title TEXT, description TEXT,
  files INTEGER NOT NULL, bytes INTEGER NOT NULL, oldest INTEGER, newest INTEGER,
  accessioned_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS copies (
  id INTEGER PRIMARY KEY, number TEXT NOT NULL REFERENCES accessions (number), kind TEXT NOT NULL,
  drive TEXT NOT NULL, drive_name TEXT NOT NULL, path TEXT NOT NULL, location TEXT NOT NULL,
  tip TEXT NOT NULL, manifest TEXT, added_at TEXT NOT NULL, verified_at TEXT, depth TEXT, state TEXT,
  UNIQUE (number, kind, drive, path)
);
CREATE UNIQUE INDEX IF NOT EXISTS copies_folder ON copies (drive, path) WHERE kind = 'folder';
CREATE INDEX IF NOT EXISTS accessions_tip ON accessions (tip);
CREATE TABLE IF NOT EXISTS accession_tips (number TEXT NOT NULL REFERENCES accessions (number), tip TEXT NOT NULL REFERENCES tips (tip), at TEXT NOT NULL, PRIMARY KEY (number, tip));
CREATE TABLE IF NOT EXISTS left_out (number TEXT NOT NULL REFERENCES accessions (number), tip TEXT NOT NULL, path TEXT NOT NULL, reason TEXT NOT NULL, PRIMARY KEY (number, tip, path));
CREATE TABLE IF NOT EXISTS held (
  drive TEXT NOT NULL, path TEXT NOT NULL, location TEXT NOT NULL, hash TEXT NOT NULL,
  number TEXT NOT NULL REFERENCES accessions (number), within TEXT NOT NULL, at TEXT NOT NULL,
  PRIMARY KEY (drive, path)
);
CREATE TABLE IF NOT EXISTS tip_bags (tip TEXT NOT NULL REFERENCES tips (tip), path TEXT NOT NULL, bag TEXT NOT NULL, PRIMARY KEY (tip, path));
CREATE TABLE IF NOT EXISTS checks (number TEXT NOT NULL, tip TEXT NOT NULL, at TEXT NOT NULL, files INTEGER NOT NULL, bytes INTEGER NOT NULL, problems TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS readers (tip TEXT PRIMARY KEY REFERENCES tips (tip), chronicle TEXT NOT NULL, at TEXT NOT NULL, readers TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS counts (number TEXT NOT NULL, tip TEXT NOT NULL, at TEXT NOT NULL, chronicle TEXT NOT NULL, readers TEXT NOT NULL);
`;

/** The accessions table from before an accession could have several copies, when it held one folder's place itself. */
const ACCESSIONS = `(
  number TEXT PRIMARY KEY, tip TEXT NOT NULL REFERENCES tips (tip),
  name TEXT NOT NULL, title TEXT, description TEXT,
  files INTEGER NOT NULL, bytes INTEGER NOT NULL, oldest INTEGER, newest INTEGER,
  accessioned_at TEXT NOT NULL, updated_at TEXT NOT NULL
)`;
/** With each accession, a folder copy to name: one at its tip if there is one, the first recorded otherwise. */
const WITH_FOLDER = `SELECT a.*, c.drive, c.drive_name, c.path, c.location FROM accessions a
  LEFT JOIN copies c ON c.id = (SELECT id FROM copies WHERE number = a.number AND kind = 'folder' ORDER BY tip = a.tip DESC, id LIMIT 1)`;

type Row = Record<string, unknown>;
const accessionOf = (row: Row): Accession => ({
  number: String(row.number), tip: String(row.tip), drive: String(row.drive ?? ''), driveName: String(row.drive_name ?? ''), path: String(row.path ?? ''), location: String(row.location ?? ''),
  name: String(row.name), ...(row.title != null && { title: String(row.title) }), ...(row.description != null && { description: String(row.description) }),
  files: Number(row.files), bytes: Number(row.bytes), ...(row.oldest != null && { oldest: Number(row.oldest) }), ...(row.newest != null && { newest: Number(row.newest) }),
  accessionedAt: String(row.accessioned_at), updatedAt: String(row.updated_at),
});
const copyOf = (row: Row): Copy => ({
  id: Number(row.id), number: String(row.number), kind: String(row.kind) as Copy['kind'],
  drive: String(row.drive), driveName: String(row.drive_name), path: String(row.path), location: String(row.location),
  tip: String(row.tip), ...(row.manifest != null && { manifest: String(row.manifest) }), addedAt: String(row.added_at),
  ...(row.verified_at != null && { verifiedAt: String(row.verified_at), depth: String(row.depth) as Copy['depth'], state: String(row.state) }),
});
const heldOf = (row: Row): Held => ({ drive: String(row.drive), path: String(row.path), location: String(row.location), hash: String(row.hash), number: String(row.number), within: String(row.within), at: String(row.at) });

/**
 * The catalog of accessions, in `vestry-catalog.sqlite` in Vestry's folder:
 * every accessioned file by its path and fingerprint, and the fingerprints
 * read so far, so a file isn't read twice. Safe to open from several
 * processes at once.
 */
export class Catalog {
  /** Statements asked for often, such as once a file, prepared once. */
  private statements = new Map<string, StatementSync>();
  private constructor(private db: DatabaseSync) {}
  private sql(text: string): StatementSync {
    let statement = this.statements.get(text);
    if (!statement) { statement = this.db.prepare(text); this.statements.set(text, statement); }
    return statement;
  }

  static open(home: string): Catalog {
    mkdirSync(home, { recursive: true });
    const db = new DatabaseSync(join(home, 'vestry-catalog.sqlite'));
    db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA synchronous = NORMAL;');
    db.exec(SCHEMA);
    db.prepare("INSERT INTO meta (key, value) VALUES ('schemaVersion', '2') ON CONFLICT DO NOTHING").run();
    Catalog.separateCopies(db);
    return new Catalog(db);
  }

  /**
   * Bring a catalog from when an accession was one folder to one where it has
   * copies: each accession's folder, each folder held as the whole of one, and
   * what was put in Porter and on a remote become its copies.
   */
  private static separateCopies(db: DatabaseSync): void {
    const old = () => db.prepare('PRAGMA table_info(accessions)').all().some(column => column.name === 'drive');
    if (!old()) return;
    const has = (table: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
    // The accessions table is made again without its place, which other tables point at meanwhile.
    db.exec('PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE');
    try {
      if (old()) {
        const into = 'INSERT OR IGNORE INTO copies (number, kind, drive, drive_name, path, location, tip, manifest, added_at)';
        db.exec(`${into} SELECT number, 'folder', drive, drive_name, path, location, tip, NULL, accessioned_at FROM accessions ORDER BY number`);
        db.exec(`${into} SELECT h.number, 'folder', h.drive, COALESCE((SELECT name FROM drives WHERE id = h.drive), ''), h.path, h.location, h.hash, NULL, h.at FROM held h WHERE h.within = '' ORDER BY h.at`);
        db.exec("DELETE FROM held WHERE within = ''");
        if (has('deposits')) db.exec(`${into} SELECT t.number, 'porter', '', 'Porter', d.store, d.store, d.tip, d.manifest, d.at FROM deposits d JOIN accession_tips t ON t.tip = d.tip ORDER BY d.at DESC; DROP TABLE deposits`);
        if (has('preserved')) db.exec(`${into} SELECT t.number, 'remote', p.store, p.remote, p.remote, p.remote, p.tip, NULL, p.at FROM preserved p JOIN accession_tips t ON t.tip = p.tip ORDER BY p.at DESC; DROP TABLE preserved`);
        db.exec(`CREATE TABLE accessions_new ${ACCESSIONS};
          INSERT INTO accessions_new SELECT number, tip, name, title, description, files, bytes, oldest, newest, accessioned_at, updated_at FROM accessions;
          DROP TABLE accessions; ALTER TABLE accessions_new RENAME TO accessions;
          CREATE INDEX IF NOT EXISTS accessions_tip ON accessions (tip);
          UPDATE meta SET value = '2' WHERE key = 'schemaVersion';`);
      }
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    finally { db.exec('PRAGMA foreign_keys = ON'); }
  }

  close(): void { this.db.close(); }

  private transaction<T>(action: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = action(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  rememberDrive(drive: Drive, now = new Date().toISOString()): void {
    this.db.prepare('INSERT INTO drives (id, name, mount, kind, seen_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET name = excluded.name, mount = excluded.mount, kind = excluded.kind, seen_at = excluded.seen_at')
      .run(drive.id, drive.name, drive.mount, drive.kind, now);
  }
  /** Where each drive was mounted when last seen, by its id. */
  mounts(): Map<string, string> {
    return new Map(this.db.prepare('SELECT id, mount FROM drives').all().map(row => [String(row.id), String(row.mount)]));
  }

  /** The fingerprint read for a file on a drive, by its path from the drive's mount. */
  fingerprint(drive: string, path: string): Fingerprint | undefined {
    const row = this.sql('SELECT size, mtime_ns, sha256 FROM fingerprints WHERE drive = ? AND path = ?').get(drive, path);
    return row ? { size: Number(row.size), mtimeNs: String(row.mtime_ns), sha256: String(row.sha256) } : undefined;
  }

  saveFingerprints(drive: string, rows: (Fingerprint & { path: string })[], now = new Date().toISOString()): void {
    if (!rows.length) return;
    this.transaction(() => {
      const put = this.db.prepare('INSERT INTO fingerprints (drive, path, size, mtime_ns, sha256, at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (drive, path) DO UPDATE SET size = excluded.size, mtime_ns = excluded.mtime_ns, sha256 = excluded.sha256, at = excluded.at');
      for (const row of rows) put.run(drive, row.path, row.size, row.mtimeNs, row.sha256, now);
    });
  }

  /** How many files below a folder have a fingerprint, and their bytes. `prefix` is the folder's path from the drive's mount. */
  fingerprintedUnder(drive: string, prefix: string): { files: number; bytes: number } {
    const like = prefix ? `${prefix.replaceAll(/[\\%_]/g, c => `\\${c}`)}/%` : '%';
    const row = this.db.prepare("SELECT COUNT(*) AS files, COALESCE(SUM(size), 0) AS bytes FROM fingerprints WHERE drive = ? AND path LIKE ? ESCAPE '\\'").get(drive, like)!;
    return { files: Number(row.files), bytes: Number(row.bytes) };
  }

  /** The next accession number for a year: 2026.001, then 2026.002. */
  /** The next accession number for a year. A number is never given out twice, even once its accession is forgotten. */
  nextNumber(year: number): string {
    const rows = this.db.prepare('SELECT number FROM accessions WHERE number LIKE ?').all(`${year}.%`);
    const given = Number(this.db.prepare('SELECT value FROM meta WHERE key = ?').get(`lastNumber:${year}`)?.value ?? 0);
    const last = Math.max(given, ...rows.map(row => Number(String(row.number).split('.')[1]) || 0));
    return `${year}.${String(last + 1).padStart(3, '0')}`;
  }

  accession(number: string): Accession | undefined {
    const row = this.db.prepare(`${WITH_FOLDER} WHERE a.number = ?`).get(number);
    return row && accessionOf(row);
  }
  /** The accession a folder is a copy of, by the folder's drive and its path from the mount. */
  accessionAt(drive: string, path: string): Accession | undefined {
    const copy = this.copyAt(drive, path);
    return copy && this.accession(copy.number);
  }
  accessions(): Accession[] {
    return this.db.prepare(`${WITH_FOLDER} ORDER BY a.number`).all().map(accessionOf);
  }

  /** An accession's copies, or every accession's: folders first, in the order they were recorded. */
  copies(number?: string): Copy[] {
    return this.db.prepare("SELECT * FROM copies WHERE ? IS NULL OR number = ? ORDER BY number, CASE kind WHEN 'folder' THEN 0 WHEN 'porter' THEN 1 ELSE 2 END, id").all(number ?? null, number ?? null).map(copyOf);
  }
  /** The folder copy at a place on a drive. */
  copyAt(drive: string, path: string): Copy | undefined {
    const row = this.db.prepare("SELECT * FROM copies WHERE kind = 'folder' AND drive = ? AND path = ?").get(drive, path);
    return row && copyOf(row);
  }
  /** Record a copy, or what it holds now if it's known already. What it was last checked against goes with its old tip. */
  saveCopy(copy: Omit<Copy, 'id' | 'addedAt' | 'verifiedAt' | 'depth' | 'state'>, now = new Date().toISOString()): Copy {
    const row = this.db.prepare(`INSERT INTO copies (number, kind, drive, drive_name, path, location, tip, manifest, added_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (number, kind, drive, path) DO UPDATE SET drive_name = excluded.drive_name, location = excluded.location, manifest = excluded.manifest,
        verified_at = CASE WHEN tip = excluded.tip THEN verified_at END, depth = CASE WHEN tip = excluded.tip THEN depth END, state = CASE WHEN tip = excluded.tip THEN state END, tip = excluded.tip
      RETURNING *`).get(copy.number, copy.kind, copy.drive, copy.driveName, copy.path, copy.location, copy.tip, copy.manifest ?? null, now)!;
    return copyOf(row);
  }
  /** Keep what comparing a copy with its tip found. */
  verifyCopy(id: number, depth: 'quick' | 'full', state: string, at = new Date().toISOString()): void {
    this.db.prepare('UPDATE copies SET verified_at = ?, depth = ?, state = ? WHERE id = ?').run(at, depth, state, id);
  }
  removeCopy(id: number): void { this.db.prepare('DELETE FROM copies WHERE id = ?').run(id); }
  /** The accession that has had this tip, now or before. */
  hadTip(tip: string): string | undefined {
    const row = this.db.prepare('SELECT number FROM accession_tips WHERE tip = ? ORDER BY number LIMIT 1').get(tip);
    return row && String(row.number);
  }

  /** Accessions whose files, as last fingerprinted, include a folder with this hash; `within` is where. */
  holding(hash: string): { number: string; name: string; within: string }[] {
    return this.sql('SELECT a.number, a.name, f.path AS within FROM tip_folders f JOIN accessions a ON a.tip = f.tip WHERE f.hash = ? ORDER BY a.number, f.path')
      .all(hash).map(row => ({ number: String(row.number), name: String(row.name), within: String(row.within) }));
  }

  /**
   * Which accessions hold the same bytes as these files, by fingerprint: for
   * each accession, how many of the files it holds and their bytes, most
   * first, and for each file, the accessions that hold it. `except` leaves
   * one out, such as the accession the files are.
   */
  shared(files: { path: string; size: number; sha256: string }[], except?: string): { by: Sharing[]; files: Map<string, string[]> } {
    this.db.exec('CREATE TEMP TABLE IF NOT EXISTS probe (path TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL); DELETE FROM probe;');
    this.transaction(() => { const put = this.sql('INSERT INTO probe (path, size, sha256) VALUES (?, ?, ?)'); for (const f of files) put.run(f.path, f.size, f.sha256); });
    try {
      const rows = this.sql(`SELECT DISTINCT p.path, p.size, a.number, a.name FROM probe p
        JOIN tip_files o ON o.sha256 = p.sha256 JOIN accessions a ON a.tip = o.tip WHERE a.number != ? ORDER BY a.number`).all(except ?? '');
      const by = new Map<string, Sharing>(), held = new Map<string, string[]>();
      for (const row of rows) {
        const number = String(row.number), path = String(row.path);
        const sharing = by.get(number) ?? { number, name: String(row.name), files: 0, bytes: 0 };
        sharing.files++; sharing.bytes += Number(row.size); by.set(number, sharing);
        held.set(path, [...held.get(path) ?? [], number]);
      }
      return { by: [...by.values()].sort((a, b) => b.files - a.files || a.number.localeCompare(b.number)), files: held };
    } finally { this.db.exec('DELETE FROM probe'); }
  }

  /** Where accessions hold a file with this fingerprint, as last fingerprinted: the accession and the file's path in it. */
  holdingFile(sha256: string, limit = 5): { number: string; name: string; path: string }[] {
    return this.sql('SELECT a.number, a.name, o.path FROM tip_files o JOIN accessions a ON a.tip = o.tip WHERE o.sha256 = ? ORDER BY a.number, o.path LIMIT ?')
      .all(sha256, limit).map(row => ({ number: String(row.number), name: String(row.name), path: String(row.path) }));
  }

  /** Keep the files and folders a tip names, once. */
  private saveTip(tip: string, files: ListedFile[], folders: ListedFolder[], now: string): void {
    if (this.db.prepare('SELECT 1 FROM tips WHERE tip = ?').get(tip)) return;
    this.db.prepare('INSERT INTO tips (tip, files, bytes, at) VALUES (?, ?, ?, ?)').run(tip, files.length, files.reduce((n, f) => n + f.size, 0), now);
    const file = this.db.prepare('INSERT INTO tip_files (tip, path, size, sha256, modified) VALUES (?, ?, ?, ?, ?)');
    for (const f of files) file.run(tip, f.path, f.size, f.sha256, Math.floor(f.modified));
    const folder = this.db.prepare('INSERT INTO tip_folders (tip, path, hash, files, bytes) VALUES (?, ?, ?, ?, ?)');
    for (const f of folders) folder.run(tip, f.path, f.hash, f.files, f.bytes);
  }

  /** Record a new accession, or a new tip for one whose files changed, with the folder they were read from as a copy at that tip. */
  saveAccession(accession: Accession, files: ListedFile[], folders: ListedFolder[], leftOut: LeftOut[]): void {
    const now = accession.updatedAt;
    this.transaction(() => {
      this.saveTip(accession.tip, files, folders, now);
      this.db.prepare(`INSERT INTO accessions (number, tip, name, title, description, files, bytes, oldest, newest, accessioned_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (number) DO UPDATE SET tip = excluded.tip, files = excluded.files, bytes = excluded.bytes,
          oldest = excluded.oldest, newest = excluded.newest, updated_at = excluded.updated_at`)
        .run(accession.number, accession.tip, accession.name, accession.title ?? null, accession.description ?? null,
          accession.files, accession.bytes, accession.oldest ?? null, accession.newest ?? null, accession.accessionedAt, accession.updatedAt);
      this.saveCopy({ number: accession.number, kind: 'folder', drive: accession.drive, driveName: accession.driveName, path: accession.path, location: accession.location, tip: accession.tip }, now);
      this.db.prepare('INSERT INTO accession_tips (number, tip, at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING').run(accession.number, accession.tip, now);
      const [year, serial] = accession.number.split('.');
      this.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = MAX(CAST(value AS INTEGER), CAST(excluded.value AS INTEGER))').run(`lastNumber:${year}`, String(Number(serial)));
      const out = this.db.prepare('INSERT INTO left_out (number, tip, path, reason) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING');
      for (const item of leftOut) out.run(accession.number, accession.tip, item.path, item.reason);
    });
  }

  /** The files a tip names, by path. */
  tipFiles(tip: string): { path: string; size: number; sha256: string }[] {
    return this.db.prepare('SELECT path, size, sha256 FROM tip_files WHERE tip = ? ORDER BY path').all(tip).map(row => ({ path: String(row.path), size: Number(row.size), sha256: String(row.sha256) }));
  }

  /** Every tip the catalog has files for, an accession's or not. */
  tips(): string[] {
    return this.db.prepare('SELECT tip FROM tips ORDER BY at, tip').all().map(row => String(row.tip));
  }

  /** The tips an accession has had, oldest first. */
  history(number: string): { tip: string; at: string }[] {
    return this.db.prepare('SELECT tip, at FROM accession_tips WHERE number = ? ORDER BY at, tip').all(number).map(row => ({ tip: String(row.tip), at: String(row.at) }));
  }

  leftOut(number: string, tip: string): LeftOut[] {
    return this.db.prepare('SELECT path, reason FROM left_out WHERE number = ? AND tip = ? ORDER BY path').all(number, tip).map(row => ({ path: String(row.path), reason: String(row.reason) }));
  }

  recordHeld(held: Held): void {
    this.db.prepare('INSERT INTO held (drive, path, location, hash, number, within, at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (drive, path) DO UPDATE SET location = excluded.location, hash = excluded.hash, number = excluded.number, within = excluded.within, at = excluded.at')
      .run(held.drive, held.path, held.location, held.hash, held.number, held.within, held.at);
  }
  /** Folders found to be already held, by where they were last seen. */
  held(): Held[] {
    return this.db.prepare('SELECT * FROM held ORDER BY at DESC').all().map(heldOf);
  }

  /** Change an accession's title or description. Empty text clears one. */
  describe(number: string, fields: { title?: string; description?: string }): void {
    for (const [column, value] of Object.entries(fields)) {
      if (value !== undefined) this.db.prepare(`UPDATE accessions SET ${column === 'title' ? 'title' : 'description'} = ? WHERE number = ?`).run(value.trim() || null, number);
    }
  }

  /**
   * Take an accession out of the catalog, with its copies and what was
   * recorded of it. The copies themselves stay as they are.
   */
  forget(number: string): void {
    this.transaction(() => {
      for (const table of ['left_out', 'accession_tips', 'held', 'checks', 'counts', 'copies', 'accessions']) this.db.prepare(`DELETE FROM ${table} WHERE number = ?`).run(number);
    });
  }

  /** The files a tip names, by path, with when each was modified. */
  listedFiles(tip: string): ListedFile[] {
    return this.db.prepare('SELECT path, size, sha256, modified FROM tip_files WHERE tip = ? ORDER BY path').all(tip)
      .map(row => ({ path: String(row.path), size: Number(row.size), sha256: String(row.sha256), modified: Number(row.modified) }));
  }

  /** Keep the bags found in a tip. A tip's bags are the same whenever it's read, so they're kept once. */
  saveBags(tip: string, bags: Bag[]): void {
    const put = this.db.prepare('INSERT INTO tip_bags (tip, path, bag) VALUES (?, ?, ?) ON CONFLICT DO NOTHING');
    for (const bag of bags) put.run(tip, bag.path, JSON.stringify(bag));
  }
  bags(tip: string): Bag[] {
    return this.db.prepare('SELECT bag FROM tip_bags WHERE tip = ? ORDER BY path').all(tip).map(row => JSON.parse(String(row.bag)) as Bag);
  }

  recordCheck(check: Check): void {
    this.db.prepare('INSERT INTO checks (number, tip, at, files, bytes, problems) VALUES (?, ?, ?, ?, ?, ?)').run(check.number, check.tip, check.at, check.files, check.bytes, JSON.stringify(check.problems));
  }
  /** The last time an accession's files were read again, and what was found. */
  lastCheck(number: string): Check | undefined {
    const row = this.db.prepare('SELECT * FROM checks WHERE number = ? ORDER BY at DESC LIMIT 1').get(number);
    return row && { number: String(row.number), tip: String(row.tip), at: String(row.at), files: Number(row.files), bytes: Number(row.bytes), problems: JSON.parse(String(row.problems)) };
  }

  /** The Chronicle sources that read the exports in a tip, as Chronicle found them. */
  readers(tip: string): { chronicle: string; at: string; readers: unknown[] } | undefined {
    const row = this.db.prepare('SELECT * FROM readers WHERE tip = ?').get(tip);
    return row && { chronicle: String(row.chronicle), at: String(row.at), readers: JSON.parse(String(row.readers)) };
  }
  saveReaders(tip: string, chronicle: string, readers: unknown[], at = new Date().toISOString()): void {
    this.db.prepare('INSERT INTO readers (tip, chronicle, at, readers) VALUES (?, ?, ?, ?) ON CONFLICT (tip) DO UPDATE SET chronicle = excluded.chronicle, at = excluded.at, readers = excluded.readers')
      .run(tip, chronicle, at, JSON.stringify(readers));
  }
  recordCount(count: Counted): void {
    this.db.prepare('INSERT INTO counts (number, tip, at, chronicle, readers) VALUES (?, ?, ?, ?, ?)').run(count.number, count.tip, count.at, count.chronicle, JSON.stringify(count.readers));
  }
  lastCount(number: string): Counted | undefined {
    const row = this.db.prepare('SELECT * FROM counts WHERE number = ? ORDER BY at DESC LIMIT 1').get(number);
    return row && { number: String(row.number), tip: String(row.tip), at: String(row.at), chronicle: String(row.chronicle), readers: JSON.parse(String(row.readers)) };
  }
}
