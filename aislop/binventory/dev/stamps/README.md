# The stamp reader

`src/reader/stamp.onnx` reads one line of coded print, such as a date in dots on the bottom of a
can. It is trained on two kinds of lines:

- Drawn by `draw.py`: dot and other fonts on metal, foil, film and paper, turned, bent, dim, with
  glare, rings and other print beside them. A quarter of the drawn dates are impossible, so that
  it reads what is there and does not correct it.
- Real ones from two published sets, both under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
  `real.csv` lists them with their text, and `real.py` cuts them out of the photos:
  - [ExpDate](https://felizang.github.io/expdate/) by Ahmet Cagatay Seker and Sang Chul Ahn (KIST),
    from *A generalized framework for recognition of expiration dates on product packages using
    fully convolutional networks*, 2022. 13 texts are corrected and unclear lines are left out.
  - [Preussenquelle Bottle-Cap Date Stamps](https://huggingface.co/datasets/aihpi/bottle-cap-date-stamps)
    by David Goll and Leonie Weber (AI Service Centre Berlin-Brandenburg, Hasso Plattner Institute),
    with Rheinsberger Preussenquelle GmbH. The lines are turned upright and 3 texts are corrected.

Lines with `test` in `real.csv` are never trained on. No photo of a binventory user is in either.
`src/reader/dates.hpp` compares what the network reads with the days that exist.

## Train it again

Python 3.12, about three hours on 16 cores:

```sh
uv venv --python 3.12 && uv pip install numpy==2.5.5 pillow==13.0.0 opencv-python-headless==5.1.0.95 onnx==1.24.0
uv pip install torch==2.16.0 --index-url https://download.pytorch.org/whl/cpu
./fonts.sh
.venv/bin/python real.py real      # 900 MB of photos
.venv/bin/python train.py reader --real real
```

Every 1000 steps it writes `reader.pt`, to go on from with `--start`, and `reader-1000.onnx` and so
on, so the run can be stopped. The mean of a few late ones can read a little better:
`python mean.py ../../src/reader/stamp.onnx reader-13000.onnx reader-16000.onnx reader-17000.onnx`.

The weights in use took 32,000 steps. 17,000 in four runs were on drawn lines only. Three runs of
5000 with `--start`, `--rate 1.2e-3` and `--share .35` or `.4` went on from there with the real
lines: first ExpDate, then the caps too, and last with other print beside half of them. They are
the end of the last run. One run from the start with today's program has not been tried.

The published lines end where the date ends. A network that has seen only those loses a date with
a lot right behind it, so `beside()` in `real.py` writes more print there.

`python draw.py lines.png` shows what the lines look like. `python photos.py FOLDER COUNT FIRST`
draws whole photos of cans and bags with their dates in `key.json`, to test the reader. Their
letters come from a font that is not in the training.

## What the numbers are

Input `x` is 1 x 3 x 32 x width, from 16 to 960 wide: red, green and blue of a line that is cut out
upright, minus the mean and divided by the contrast of its gray. Output `y` has a step for every 4
pixels, with the logarithms of the probabilities of nothing and of each letter in `CHARS`.

The weights are under the license of this repository, the fonts under the SIL Open Font License.
