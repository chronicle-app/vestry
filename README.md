# Vestry

[![npm](https://img.shields.io/npm/v/@chronicle.app/vestry?label=npm)](https://www.npmjs.com/package/@chronicle.app/vestry)
[![CI](https://github.com/chronicle-app/vestry/actions/workflows/ci.yml/badge.svg)](https://github.com/chronicle-app/vestry/actions/workflows/ci.yml)

A personal digital archiving CLI for sorting out your drives, taking in what
you want to keep, and checking it over the years.

You survey a drive and mark what's worth keeping. Each folder you take in
becomes an **accession**: a number, like 2026.001, and a fingerprint of every
file in it. Later you can check that nothing has changed or decayed, see what
your exports hold, and preserve the files in Porter. Your files stay where
they are, and nothing on disk changes.

## Install

To try it without installing:

```sh
npx @chronicle.app/vestry --help
```

To install the `vestry` command:

```sh
npm install -g @chronicle.app/vestry
```

The bare npm name is blocked by the registry's similarity check for now; a
request to release it is pending.

## Usage

**Sort out a drive.** `survey` shows a folder or drive as a map of what takes
up space. Mark each place take in, unsure, ignore, or dispose later, and add
notes.

```sh
vestry survey /Volumes/Backup
```

**Take in what you marked.** `intake` goes through the folders marked
take in or unsure in every survey, one at a time. `accession` takes one
folder in directly. A folder with the same files as an accession, such as one
on a NAS, is recorded as another copy of it.

```sh
vestry intake                                  # go through what's waiting
vestry intake --fingerprint                    # read the files ahead of time
vestry accession /Volumes/Backup/School        # accessioned as 2026.001
```

**Find it again, and check it.** `list` shows every accession and whether its
folder is there. `check` reads every file again and tells a damaged file from
one that was changed.

```sh
vestry list
vestry show 2026.001
vestry edit 2026.001 --title "School work"
vestry check 2026.001
```

**Count what's inside.** `count` asks [Chronicle](#chronicle) which exports an
accession holds and how many records each has, over which years.

```sh
vestry count 2026.001
```

**Preserve it.** `preserve` puts an accession's files in Porter, Chronicle's
blob store, to copy on to a remote. `check` with no accession looks over
every one, in its folder and in Porter.

```sh
vestry preserve 2026.001
vestry check
vestry store                # what's taking up space in Porter
```

Add `--json` to any command for scripts.

## How it works

**An accession is a folder and its fingerprints.** Every file is recorded by
its path, size, and SHA-256. The folder's **tip** is a hash of all of them, so
it names exactly what the files were. Taking the folder in again keeps its
number and gives it a new tip if anything changed. Places marked ignore or
dispose later are left out, along with links, other drives, and files like
.DS_Store.

**A file is read once.** Fingerprints are kept by drive, so a file is read
again only when its size or modified time changes. `check` reads everything,
whatever its modified time says.

**A BagIt bag is a folder like any other.** Its files are taken in as they
are, and its SHA-256 manifest is compared with their fingerprints, so you know
whether the bag is complete.

**The catalog is separate from the files.** It lives outside your archive, in
the platform's application-data directory:

| macOS | `~/Library/Application Support/Vestry` |
| --- | --- |
| Linux | `$XDG_DATA_HOME/vestry` or `~/.local/share/vestry` |
| Windows | `%APPDATA%\Vestry` |

Pass `--home DIR` to use a different one. Survey marks, notes, and every
accession exist only there, so back it up too.

## Commands

| Command | What it does |
| --- | --- |
| `survey DIR` | Map a folder's sizes and mark each place take in, unsure, ignore, or dispose later |
| `intake [DIR]` | Go through the folders marked take in or unsure in every survey |
| `accession DIR` | Take a folder into the catalog under an accession number, with every file's fingerprint |
| `list` | Show your accessions, whether each one's folder is there, and whether it's preserved |
| `show ACCESSION` | Show what the catalog has on an accession |
| `edit ACCESSION` | Change an accession's title or description |
| `check [ACCESSION]` | Read every file again and compare it with its fingerprint, or look over every accession |
| `count ACCESSION` | Count the records in each export it holds, using Chronicle |
| `preserve [ACCESSION]` | Put an accession's files in Porter, to copy on to a remote |
| `store [ACCESSION]` | Show what's taking up space in Porter, as a map |
| `forget ACCESSION` | Take an accession out of the catalog. Its folder stays as it is |

`ACCESSION` is an accession number, like 2026.001, or the path of its folder.
Run `vestry COMMAND --help` for options.

Common options:

| Option | Effect |
| --- | --- |
| `--json` | One machine-readable result, no formatting |
| `--events` | NDJSON progress and result |
| `--quiet` | Hide routine progress; keep results and errors |
| `--color MODE` | `auto`, `always`, `never`; respects `NO_COLOR` |
| `--home DIR` | Use a separate catalog (normally automatic) |

## Chronicle

Vestry is the intake layer for [Chronicle](https://chronicle.app)
([source](https://github.com/chronicle-app/chronicle/)), which turns personal
data exports into a searchable, connected history. Each works without the
other. `survey` and `count` run Chronicle to find the exports in a folder and
the source that reads each. Install it with `npm install -g @chronicle.app/cli`.

## Roadmap

**Today.** Survey a drive and mark what to keep. Take folders in as
accessions, check them, count the records in their exports with Chronicle,
and preserve them in Porter.

**Next.** Find an accession again after its folder moves or its drive is
mounted somewhere else. Group accessions into collections, and add to one
over time.

**Later.** Processing. Attach code to an accession and run it against a
checked copy. Vestry records each run and its outputs but never lets a
processor touch the files. [Chronicle's source plugins](https://github.com/chronicle-app/chronicle#sources)
are the first processors.

**Housekeeping.** Qualify NAS and Windows, which are untested today.

## The name

The vestry of an English parish church began as its wardrobe: the room where
the vestments and the plate were kept. But it became known for the chest that
sat in it. From 1538 every parish had to keep a register of baptisms,
marriages, and burials in
[a locked coffer](https://tudortreasures.net/thomas-cromwell-and-the-parish-registry/),
and the coffer soon held
[the surveys of church land and the minutes of what the parish had decided](https://www.whodoyouthinkyouaremagazine.com/tutorials/religious/parish-chest).
The vestry was where you went to find out what the parish owned, where it was,
and what had been done about it.

That is the job this tool takes on. Your files stay on whatever disks you
choose. Vestry keeps the account: what each accession is, where it is, when it
was last checked, and what has been done with it.

## Develop

```sh
npm ci && npm link
npm test
```
