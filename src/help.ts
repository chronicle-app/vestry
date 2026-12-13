/** A flag as help lists it: how it's typed, the value it takes, and what it does. */
export type Flag = [name: string, value: string | undefined, text: string];

/** What `vestry COMMAND --help` says: a line on what it does, then the details and its flags. */
export interface CommandHelp {
  summary: string;
  /** Paragraphs, with commands and flags in backticks. */
  details?: string[];
  flags?: Flag[];
}

export const COMMANDS: Record<string, CommandHelp> = {
  survey: {
    summary: 'Explore a folder as an outline and a map of its sizes, and mark what intake takes in',
    details: [
      'The folder shows as an outline on the left, a map of sizes in the middle, and details of what\'s selected on the right. ↑ and ↓ move through the outline, and → and ← open and close rows. A folder opens to its folders and files together, largest first. Enter opens the folder at the cursor and moves to the largest thing in it, and esc goes up to the folder it\'s in.',
      'The map shows the folder that holds the selected row. Tab moves the arrow keys onto it, where they go from tile to tile, enter goes into a folder, and esc goes up a level. Tab again goes back to the outline. The selection is blue where the arrow keys act and gray in the other pane.',
      'Each folder and file in the map is a rounded card sized by its bytes, with its name on the top border, and what\'s in a folder shows in its card as solid tiles. Tiles get smaller down to a single cell, as blocks and then thin lines with no name. What\'s smaller still shows as specks in the room it takes together. f sizes by how many files they hold instead. m changes what the colors show, and v how the map is drawn. V goes back through the drawings.',
      'The details show when a folder\'s files were modified, their types, and the first lines of a few text files. For a file, they show its type, its share of the folder, when it was modified and created, and its first lines if it\'s text. Space hides them.',
      'Mark what each place goes on to, on a folder or a single file. Press 1 for take in: it shows with → until it\'s in the catalog, and then in green, with its accession number. 2 for unsure, to decide in `vestry intake`. 3 for ignore, for what you don\'t need to care about. 4 for dispose later. 0 clears a mark. A mark on a folder covers everything in it, unless you mark something inside it differently. n adds a note, shown with ✎, and it becomes the accession\'s description. z undoes, and u jumps to the biggest part not surveyed yet. A folder with nothing marked on it or inside it is in fog. A folder that\'s an accession already shows its number.',
      'Nothing on disk changes. Choices and notes are kept in the catalog. App bundles and photo libraries are single rows, symlinks aren\'t followed, and the walk stops at other drives. A BagIt bag is a folder like any other, and the guess column names it.',
      'With Chronicle installed, the survey looks for the exports it can read below the folder, and the guess column shows the source that reads each one. When the selection rests on an export, or a folder in one, Chronicle counts what it holds and the details show its records by type and when they\'re from. A folder with a few exports in it has each counted. Counts are kept in the catalog until the export\'s files change.',
      't widens the outline into a table, with each folder\'s file count, a guess at what it is from its names, and when its files were modified. / searches file and folder names. o opens what\'s selected with its app, and O shows it in Finder.',
      'The walk is saved, so the map opens at once next time. Press r, or pass `--refresh`, to walk the folder again. With `--json`, it prints the totals and your choices without the map.',
    ],
    flags: [['--refresh', undefined, 'Walk the folder again rather than opening the saved walk']],
  },
  intake: {
    summary: 'Go through the folders marked take in or unsure in every survey, and take them in',
    details: [
      'One list for every survey: the folders marked take in or unsure that aren\'t accessions yet. Folders on drives that are plugged in come first, then the ones marked most recently. A folder marked inside another is decided with it. Given a folder, it shows only what\'s in it.',
      'At a terminal, intake is a screen: the list on the left, and a card for the selected folder on the right. Folders are fingerprinted in the background, the selected one first, and the card shows how each compares with what\'s in the catalog: an accession already, held by one, or sharing files with some.',
      'Enter accessions the selected folder: at once if it\'s fingerprinted, or as soon as it is. A accessions every folder marked take in with nothing to decide, and shows which first. One that turns out to share files with an accession, even one accessioned along with it, stays on the list for you to decide. l leaves out files that couldn\'t be read. 2 marks a folder unsure, and 3 ignore or 4 dispose later take it off the list. n edits its note, which becomes the accession\'s description. r fingerprints it again, after you fix a file. o opens it, and O shows it in Finder. q quits; what\'s fingerprinted is kept, and what\'s left waits for next time.',
      '→ goes into the folder\'s files, as a tree, with the details of what\'s selected beside it: a file\'s fingerprint, the accessions that have the same bytes, and why anything is left out or weeded. Mark something inside with 1 to 4, as in survey, or clear its mark with 0, and the folder is fingerprinted again to follow. So 0 on a folder marked ignore takes it in with the rest. esc goes back to the list.',
      'Piped, or with `--json`, it prints the list instead.',
      'With `--fingerprint`, it reads every file in those folders and keeps each one\'s fingerprint, so taking them in later is quick and overlap with what you have shows at once. Fingerprinting reads every file and records a fingerprint of its contents. Nothing on disk changes. A file is read again only if its size or modified time changes, so an interrupted run picks up where it stopped.',
      'Folders on a drive that isn\'t plugged in stay in the list, marked unplugged, until you plug it in.',
    ],
    flags: [['--fingerprint', undefined, 'Fingerprint the files in the folders waiting, or in the folder given']],
  },
  accession: {
    summary: 'Take a folder into the catalog as an accession, with a number and every file\'s fingerprint',
    details: [
      'Fingerprints every file in the folder and records each by its path, size, and fingerprint under a new accession number, like 2026.001. The folder\'s tip, a hash of everything in it, names what its files are now. Nothing on disk changes.',
      'Places marked ignore or dispose later in a survey are left out, and so are links, other drives, and files a computer makes on its own, like .DS_Store. A note on the folder in survey becomes its description.',
      'An accession can have many copies: a folder on this computer, another on a drive or a NAS. A folder with the same files as an accession, or the files it had before it changed, is recorded as another copy of it. One that\'s a folder inside an accession is recorded as held. Neither is accessioned again.',
      'If the folder is a copy of an accession already, the accession keeps its number, and gets a new tip if the files changed. Its other copies are then behind until they hold the same files. `vestry show` lists them.',
      'A file that can\'t be read, changes while it\'s read, or is in iCloud and not downloaded stops it. Fix the file and run it again, or pass `--leave-out` to record it as left out.',
      'A BagIt bag in the folder, or the folder itself if it\'s one, is taken in like any other files. Its SHA-256 manifest is compared with the fingerprints just read, and the result says whether every file matches. A packed bag keeps its files in data.zip, where they can\'t be compared.',
    ],
    flags: [
      ['--title', 'TEXT', 'A title for the accession'],
      ['--description', 'TEXT', 'A description. Otherwise the folder\'s note from survey'],
      ['--leave-out', undefined, 'Leave out files that can\'t be read, and list them as left out'],
    ],
  },
  list: {
    summary: 'Show your accessions, how many copies each has, whether a folder of it is there, and whether it\'s preserved',
    details: ['An accession is available when one of its folders is there, missing when a folder\'s drive is plugged in but the folder isn\'t on it, and unplugged when none of its drives is plugged in. Copies counts its folders, and what\'s in Porter and on a remote. Nothing is read from the folders.'],
  },
  show: {
    summary: 'Show what the catalog has on an accession',
    details: ['Its copies and where each is, what\'s in it, what was left out, the BagIt bags in it, and when its files were last checked, counted, and preserved. A copy that\'s behind holds what the accession was before its files changed. Nothing is read from its folders.'],
  },
  edit: {
    summary: 'Change an accession\'s title or description',
    details: ['They live in the catalog, so the folder never changes. Empty text clears one.'],
    flags: [
      ['--title', 'TEXT', 'A title'],
      ['--description', 'TEXT', 'A description'],
    ],
  },
  check: {
    summary: 'Read every file in each copy of an accession again and compare it with its fingerprint, or look over every accession',
    details: [
      'A file whose bytes changed while its size and modified time stayed the same is damaged. One modified since it was taken in is changed, and so is one that\'s missing. Files added since aren\'t part of the accession, so they aren\'t read. Run `vestry accession` on the folder to take it in as it is now.',
      'Every copy that can be reached is read: each folder whose drive is plugged in, and the copy in Porter, where each blob is compared with its fingerprint. Give a folder\'s path to read only that copy. A copy that\'s behind is compared with the files it was recorded with.',
      'With no accession, it looks over every copy of every one: that each file is in its folder and in Porter at the size it was taken in with, and that Porter still counts a checked copy on the remote. Nothing is read, so it\'s quick. Pass `--full` to read every file instead.',
      'What\'s found of each copy is kept with it, and `vestry show` prints it. Nothing on disk changes. Exits 3 when a file is damaged, and 1 when one changed or is missing.',
    ],
    flags: [
      ['--full', undefined, 'With no accession, read every file rather than look at names and sizes'],
    ],
  },
  count: {
    summary: 'Count the records in each export an accession holds, with Chronicle',
    details: [
      'Chronicle finds each export in the accession\'s folder and the source that reads it. The readers are kept with the accession\'s files, and found again when they change. Use `--find` to ask again, as after updating Chronicle or its plugins.',
      'It prints a row per record type. Exports that weren\'t counted are named on stderr, and `--json` has everything. Each count is kept in the catalog, and `vestry show` prints the latest.',
      'Install Chronicle with `npm install -g @chronicle.app/cli`. Exits 1 when Chronicle couldn\'t count an export.',
    ],
    flags: [['--find', undefined, 'Ask Chronicle again which exports the accession holds']],
  },
  preserve: {
    summary: 'Put an accession\'s files in Porter, Chronicle\'s blob store, to copy on to a remote',
    details: [
      'An accession is preserved once a remote has a checked copy of every file. Until then it\'s local: Porter\'s copy is the only one besides the folder. `vestry list` shows which. Run it again later to see whether Porter has finished uploading.',
      'Each file goes into Porter under its fingerprint, and Porter checks the bytes as it writes them. A file that changed since it was fingerprinted stops it. Run `vestry accession` on the folder again, then preserve it. Files Porter has already aren\'t read, so the drive is only needed for what\'s new.',
      'With no accession, it takes every one that isn\'t preserved yet. A list of the accession\'s files goes in too, so the folder can be rebuilt from Porter alone. Nothing in the folder changes, and its files take up space a second time, in Porter.',
      'Exits 1 when an accession\'s files couldn\'t be put in Porter. Run `vestry check` to compare what\'s there with the catalog.',
    ],
    flags: [
      ['--porter', 'DIR', 'Porter\'s folder, rather than the one in Chronicle\'s data'],
      ['--mirror', 'DIR', 'Copy every blob on to this folder too. It counts as a remote'],
    ],
  },
  store: {
    summary: 'Show what\'s taking up space in Porter, as a map',
    details: [
      'At a terminal, it\'s the survey\'s map of what Vestry has in Porter: each accession a folder, holding its files as it names them. The arrow keys move from tile to tile, enter goes into a folder, and esc goes up. The bottom line names what\'s selected and its size, and space shows its details. Nothing can be marked, and nothing in Porter changes.',
      'Porter knows a blob by its CID and size, and the catalog knows every file\'s path and fingerprint, which spells its blob\'s CID. Files with the same bytes are one blob, counted once, under the first accession that has it. Blobs from files no accession has now are under Earlier files. Blobs the catalog has no file for aren\'t Vestry\'s, and only their size is told.',
      'With an accession, it prints what the accession takes up, its largest files there, and which other accessions have the same bytes. Piped, or with `--json`, it prints the totals.',
    ],
    flags: [['--porter', 'DIR', 'Porter\'s folder, rather than the one your accessions are in']],
  },
  forget: {
    summary: 'Take an accession out of the catalog, or one copy of it',
    details: ['Give a folder\'s path to forget just that copy, as when its drive is gone. The accession stays while it has another folder. Forgetting an accession forgets its copies with it, and its number isn\'t used again. Nothing on disk changes, and a folder still marked take in in a survey waits in `vestry intake` again.'],
  },
};

/** The commands the root help lists first, and the rest. */
export const EVERYDAY = ['survey', 'intake', 'accession', 'list', 'show', 'edit', 'check', 'count', 'preserve', 'store', 'forget'];
export const MORE: string[] = [];

export const GLOBAL_FLAGS: Flag[] = [
  ['--home', 'DIR', 'Use a separate catalog, rather than this computer\'s usual one'],
  ['--json', undefined, 'Print one result as JSON, for scripts'],
  ['--events', undefined, 'Print progress and the result as JSON lines'],
  ['-q, --quiet', undefined, 'Print only results, warnings, and errors'],
  ['--color', 'MODE', '`auto`, `always`, or `never`. `NO_COLOR` works too'],
  ['-h, --help', undefined, 'Show help'],
];
