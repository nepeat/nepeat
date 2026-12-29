# The networks that read a date

Five networks in `/opt/ocr` work on a photo, one after the other:

| File | What it does | From |
| --- | --- | --- |
| `finder.onnx` | Sees where a date is on the whole photo | PP-OCRv6 tiny detection, trained further with `finder.py` |
| `det.onnx` | Finds all lines of print, for the captions and the lot | PP-OCRv6 tiny detection, as published |
| `stamp.onnx` | Reads every line, in 2 ms | Our own, `train.py` |
| `expert.onnx` | Reads the lines that may have a date again, in 40 ms | PP-OCRv6 small recognition, trained further with `train.py --net` |
| `purpose.onnx` | Looks at the print around a date and tells a best-by date from the day the package was made, also in Korean, Cyrillic and other letters that nothing here can read | The eyes of PP-OCRv6 small recognition, trained further with `purpose.py` |

`src/reader/dates.hpp` compares what they read with the days that exist. A date is only called clear if most
letters say it by themselves, no number goes on around it, and no other date comes close. A second date beside it, print that
runs off the photo and a caption that says "made on" make it uncertain.

## What they learned from

- Lines drawn by `draw.py`: dot and other fonts on metal, foil, film and paper, turned, bent, dim, with
  glare, rings and other print beside them. A quarter of the drawn dates do not exist, so that the
  networks read what is there and do not correct it.
- Captions drawn by `purpose.py` onto real photos of dates that have none: the words in `captions.py`, in about forty languages.
- 16.5 GB of real photos, 12,440 of them, with 13,804 dates. `gather/` has the programs that found them and
  put the readings together. No photo of a binventory user is among them.
  - [Open Food Facts](https://world.openfoodfacts.org) by its contributors, [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/)
  - [ExpDate](https://felizang.github.io/expdate/) by Ahmet Cagatay Seker and Sang Chul Ahn (KIST),
    from *A generalized framework for recognition of expiration dates on product packages using
    fully convolutional networks*, 2022, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
  - [Preussenquelle Bottle-Cap Date Stamps](https://huggingface.co/datasets/aihpi/bottle-cap-date-stamps)
    by David Goll and Leonie Weber (AI Service Centre Berlin-Brandenburg, Hasso Plattner Institute),
    with Rheinsberger Preussenquelle GmbH, CC BY 4.0

A date counts when two readers of different families saw the same one and the text recognition of the source
or the label of a published set agrees, or when the strongest reader agrees with one of another family. In a random 300,
none had a wrong digit and three were no date of the package. What a date is for was asked once more with the date in the middle
of the picture, and a third time where the answers differed. Of the
dates that the first reader had called a day of production, only half were one: it could not read the captions in Korean.

One product in ten is only for testing and one in twelve for finding limits. `real.csv` lists the lines of the two
published sets, as they were cut for the first version. Its lines with `test` are never trained on, and those with
`unused` show a cap that is also in a test line.

## Train them again

Python 3.14 with `torch`, `transformers`, `opencv-python-headless`, `pillow`, `onnx`, `fonttools`, `arabic-reshaper`, `python-bidi` and a graphics card with 12 GB. `EXPIRATION_MODEL` is the
folder with the photos, and `gather/README.md` says how to fill it.

```sh
./fonts.sh
python real.py $EXPIRATION_MODEL/real252
cd $EXPIRATION_MODEL
python train.py runs/expert --net weights/PP-OCRv6_small_rec_safetensors --real real252 real --steps 12000 --batch 96 --rate 5e-4
python train.py runs/stamp --real real252 real --steps 20000 --rate 2e-3
python finder.py . runs/finder --net weights/PP-OCRv6_tiny_det_safetensors --steps 16000
python purpose.py crops .
python purpose.py train . runs/purpose-first --net weights/PP-OCRv6_small_rec_safetensors --steps 11000 --rate 8e-4 --batch 40 --memory .36
python purpose.py train . runs/purpose --net weights/PP-OCRv6_small_rec_safetensors --start runs/purpose-first.pt --steps 6000 --rate 4e-4 --batch 40 --memory .36 --seed 7
```

While it runs, each one is scored on the lines or photos for finding limits. `--check test` gives the last word.

## Test the reader

- `tsx score.ts FOLDER IMAGE` says how the app answers for a folder of photos: sure and right, uncertain, nothing, or sure and
  wrong, which must never be. `gather/tests.py` writes such folders.
- `gather/tests.py taught` writes the photos that the networks learned from. They say nothing about reading, but among eight thousand of
  them the mistakes in choosing a date show up.
- `python traps.py FOLDER` draws photos of days that do not exist, hours, codes and telephone numbers.
- `python photos.py FOLDER COUNT FIRST` draws whole photos of cans and bags with their dates in `key.json`. Their
  letters come from a font that is not in the training. `python draw.py lines.png` shows what the drawn lines look like.

## What the numbers are

`stamp.onnx` and `expert.onnx` take `x`, 1 x 3 x 32 x width, from 16 to 960 wide: red, green and blue of a line that is cut out
upright, minus the mean and divided by the contrast of its gray. They give `y` with a step for every 4
pixels, with the logarithms of the probabilities of nothing and of each letter in `CHARS`.

`finder.onnx` takes a photo of at most 1280 x 960 pixels, from -0.5 to 0.5. For every 4 x 4 pixels it gives how likely the middle of a date
is there, how far away the middle is, how wide and high the date is and which way it runs.

`purpose.onnx` takes 640 x 128 pixels, from -0.5 to 0.5: the date upright, 24 high and with its middle at 380, 64. It gives how much
speaks for best before, for a day of production and for neither. Where that leaves a doubt, the reader asks again with the date 1.3 times as
high. A date that is a day of production by 30 % goes behind the others, and by 15 % it is no longer called clear, except on bare metal,
which has no captions.

## Licenses

The three networks from PP-OCRv6 and `det.onnx` are under Apache-2.0, see `src/reader/NOTICE`. The fonts are under the SIL Open Font License. Whether weights are
bound by the licenses of the photos that they were trained on is not settled, so pass the networks on with the list of sources above.
