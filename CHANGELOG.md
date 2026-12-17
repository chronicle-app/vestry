# Changelog

## Unreleased

- Vestry is now Arca: the package is `@chronicle.app/arca` and the command is `arca`. The catalog's folder is Arca, not Vestry, and the first run moves the old one there, and says so. `VESTRY_PORTER` is now `ARCA_PORTER`
- `survey DIR` shows a folder or drive in three panes: an outline to move through, a treemap of what takes up space in the folder you're in, and details of what's selected. Mark what each folder and file goes on to: take in, unsure, ignore, or dispose later, and add notes. Anything unmarked is unsurveyed. A mark covers what's inside unless something inside is marked differently. Marks go to an append-only log in the catalog, and the walk is saved so it opens at once next time. Nothing on disk changes. `--json` prints the totals and choices without the screen
- In the outline, → and ← open and close rows. A folder opens to its folders and files together, largest first. Enter opens a folder and moves to the largest thing in it, and esc goes up to the folder it's in
- In the map, each folder and file is a rounded card with its name on the top border, and what's in a folder shows in its card as solid tiles. Tiles get smaller down to a single cell, as blocks and then thin lines with no name, and what's smaller still shows as specks in the room it takes together. f sizes them by file count rather than bytes. A folder with nothing marked on it or inside it is in fog, and a note shows as ✎
- Tab moves the arrow keys onto the map, where they go from tile to tile, enter goes into a folder, and esc goes up a level. The selection is blue where the arrow keys act and gray in the other pane
- m changes what the map's colors show: choices, progress, file types, age, or fog of war. v changes how it's drawn, and V goes back, from boxes and lines to blocks, shades, and plain ASCII
- For a file, the details show its type, its share of the folder, and when it was modified and created
- The details show a sparkline of when the files were modified, their types by share of bytes, and the first lines of a few text files. Space hides them
- t widens the outline into a table with each folder's file count, a guess at what it is from its names, and a timeline on a shared year axis
- With Chronicle installed, `survey` finds the exports Chronicle can read below the folder, and names the source that reads each in the table's guess column. Selecting an export, or a folder in one, counts what it holds in the background, and the details show its records by type and when they're from. Counts are kept in the catalog until the export's files change
- / searches file and folder names, largest first. o opens the selection with its app, and O shows it in Finder
- The Chronicle record count that `survey` did is now `count`
- `intake` goes through the folders marked take in or unsure in every survey, as one queue: folders on drives that are plugged in first, then the most recently marked. A folder marked inside another is decided with it, and one on a drive that isn't plugged in shows as unplugged. At a terminal it's a screen: the list, and a card for each folder showing how it compares with the catalog, while folders are fingerprinted in the background. Enter takes a folder in, at once if it's fingerprinted already. A takes in every one with nothing to decide, and 2, 3, and 4 mark it unsure, ignore, or dispose later. → shows a folder's files as a tree, with each one's fingerprint, the accessions with the same bytes, and why anything is left out. Marks made there change what the folder takes in. Piped or with `--json`, it prints the list. `--fingerprint` reads the files ahead of time without the screen
- `accession DIR` takes a folder into the catalog under an accession number, like 2026.001, with every file's path, size, and fingerprint, and a tip that names what its files are now. Places marked ignore or dispose later are left out, along with links, other drives, and files like .DS_Store. Nothing on disk changes. Accessioning a folder again keeps its number, and gives it a new tip if its files changed. A folder an accession already holds, whole or as a folder inside it, is recorded as held instead
- Fingerprints are kept in the catalog by drive, so a file is read again only when its size or modified time changes. Drives are known by volume UUID, or by host and share for a network share, so a drive is recognized wherever it's mounted
- In `survey` and `intake`, the mark that was called accession is take in, shown with → in a cooler color: it's a plan, and nothing's an accession until it's in the catalog. Green and ✓ are kept for what is, and a folder that's an accession shows its number. `--json` still says `accession` for the mark. The top line says how much is accessioned and how much is waiting, and the details say how many copies an accession has and whether it's in Porter. Marks an older survey made as keep, maybe, and toss read as accession, unsure, and dispose later
- Packages are gone: accessions are the only thing in the catalog. `create`, `pack`, `unpack`, `cp`, `mv`, `eject`, `scan`, `cache`, `gather`, `describe`, `register`, `cleanup`, `history`, and `recover` are removed, along with `--plan` and `--offline`, and the package registry isn't read
- `list`, `show`, `edit`, `check`, `count`, and `forget` take an accession number, like 2026.001, or its folder's path. `list` says whether each accession's folder is there, missing, or on a drive that isn't plugged in
- `check` reads every file in an accession again and compares it with its fingerprint. A file whose bytes changed while its size and modified time didn't is damaged, and it exits 3. One modified since is changed, and it exits 1. Each check is kept, and `show` prints the last
- `count` runs Chronicle on an accession's folder, and keeps the readers it finds until the accession's files change
- `forget` takes an accession out of the catalog. Its number is never given out again
- A BagIt bag is a folder like any other. `survey` walks into it and names it in the guess column, and `accession` takes in its files and compares its SHA-256 manifest with their fingerprints: complete, damaged, incomplete, or packed in data.zip
- `preserve [ACCESSION]` puts an accession's files in Porter, Chronicle's blob store, each under the CID its fingerprint spells, with a list of them so the folder can be rebuilt from Porter alone. Porter checks the bytes as it writes them, so a file that changed since it was fingerprinted stops it. Files Porter has already aren't read. An accession is local while Porter's copy is the only one, and preserved once a remote has a checked copy of every file; `list` shows which. With no accession, it takes every one that isn't preserved yet. `--mirror DIR` copies every blob on to a second folder, which counts as a remote. Porter isn't released yet, so set `ARCA_PORTER` to a built checkout of it
- `intake` shows the copies of the accession a folder is, or would be, a copy of: where each is, whether its drive is plugged in, and whether the accession is in Porter. Closing it says how many of the accessions taken in aren't in Porter yet
- An accession has copies: folders on different drives, what's in Porter, and what's on a remote. `accession DIR` on a folder with the same files as an accession, or the files it had before it changed, records it as another copy. `show` lists an accession's copies and says which are behind, `list` counts them, and `forget PATH` forgets one copy. A catalog from before is brought over the first time it's opened
- `check` with no accession looks over every copy of every one: that each file is in its folder and in Porter at the size it was taken in with, and that Porter still counts a checked copy on the remote. It reads nothing, and `--full` reads every file. `check ACCESSION` reads every copy that can be reached, Porter's too, and `check PATH` reads one folder. What's found of each copy is kept with it. Exits 3 when a file or blob is damaged, and 1 when one changed or is missing
- `store` shows what Arca has in Porter as the survey's map: each accession a folder, holding its files as it names them, at the size of their blobs. Porter knows a blob by its CID and size, and the catalog knows every file's path and fingerprint, so it matches the two. A blob is counted once, blobs from files no accession has now are under Earlier files, and only the size of what isn't Arca's is told. `store ACCESSION` lists an accession's largest files there. Nothing in Porter changes

## 0.2.0

- `survey` counts the records in each export a package holds, using Chronicle's `chronicle` command, and keeps the readers it finds and each dated survey in the catalog. It prints a row per record type, for grep and awk
- `scan` lists the exports Chronicle recognizes outside any package, as folders or ZIPs to package next
- A Chronicle from before `scan` and `survey` is treated like none: `survey` exits 4 and says to update it, and `scan` finds packages only
- `history`, `recover`, and `cache list` print a table with a row per operation or copy, as do the copies and readers in `show` and `scan`, for grep and awk
- `show` lists a package's readers and its latest survey
- Output looks and reads like Chronicle's: a `✓` or `✗` summary line, notices stamped with the time, `✗ Error:` with a `↳` hint that names a command to run, commands in cyan (in backticks without color), and a live progress line at a terminal. Errors in `--json` carry the hint as `hint`
- An ambiguous package names a command to run for each copy, and a mistyped command suggests the one you meant
- `forget PATH` forgets just that copy, as when its drive is gone, rather than the whole package; a package's last copy still forgets the package. `show` suggests it for a copy that's missing

## 0.1.0

First public release.

- `create` packages a folder in place or a ZIP as a packed package
- `check`, `list`, `show`, `edit`, `scan`, `cp`, `mv`, `pack`, `unpack`, `eject`, `forget`
- Catalog of titles, descriptions, notes, copy locations, and operation history kept outside the packages
- Content-based package identity, shared across copies and across packed and expanded forms
- Crash-safe operations with `recover` and explicit `cleanup`
- Expanded packages are BagIt 1.0 bags with SHA-256 manifests
