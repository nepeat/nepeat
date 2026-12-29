# The photos with dates

16.5 GB of photos of real packages with the date that is printed on them, for training the networks in `dev/stamps`. They are not in the
repository: only these programs, which find them again, and the list of sources. The folder that they fill is `$EXPIRATION_MODEL`.

| Where | What |
| --- | --- |
| `manifest.jsonl` | One line for each photo: source, author, license, checksum, kind of package, split, and its lines with place, readings, date and what the date means |
| `photos/` | The files as they were published |
| `lines/` | Each line cut out, as the readers saw it |
| `readings/` | What each reader said about each sheet, one folder for each round, with the key that says which cell was which line |
| `purposes.jsonl` | What each date is for, as `purposes.py` settled it |
| `real/` | The confirmed lines as the training takes them, with the checksum of the manifest they came from |
| `real252/` | The lines of the first training, from the two published sets. Its 724 test lines are unchanged |
| `tests/` | Whole photos as the app sends them: `expdate` and `off` for the last word, `tune` for finding limits |

## What counts

A line counts when readers of two families read the same date and the text recognition of the source or the label of the published set
agrees, or when the strongest reader agrees with one of another family. A second date that two others saw in its place makes it a tie, and
a tie does not count. `count.py` looks at the files themselves and counts only photos that are unique, under an open license and have such a line.

One product in ten is for testing and one in twelve for finding limits, with all its photos. A photo that shows the package of a test photo
is `unused`. A test photo needs one clear best-by date: the last reader has looked at every date of production and at every photo with two dates.

## The order of the programs

1. `meta.py`, `scan.py`, `pick.py` and `fetch.py` read the product list and the text files of Open Food Facts, pick the photos that may show a date and get them. `sets.py` adds the two published sets.
2. `join.py` and `same.py` find copies and parts of other photos.
3. `sheets.py`, `third.py` and `context.py` draw numbered sheets for the readers, `review.py` for sorting the photos, with the help of `faces.py`. Readers are vision models of two families that do not know of each other, and see no label.
4. `merge.py` puts the readings together and says which lines need another look. Repeat from 3 until none are left.
5. `purposes.py` settles what each date is for.
6. `lines.py` and `tests.py` write what training and testing need. `count.py` counts, and `audit.py` draws a random sample to check by eye.
