# The stamp reader

`src/reader/stamp.onnx` reads one line of coded print, such as a date in dots on the bottom of a
can. It is trained on lines that `draw.py` draws: dot and other fonts on metal, foil, film and
paper, turned, bent, dim, with glare, rings and other print beside them. No photo is used, so
nothing of anybody's packages is in it. A quarter of the drawn dates are impossible, so that it
reads what is there and does not correct it. `src/reader/dates.hpp` compares its answer with the
days that exist.

## Train it again

Python 3.12, about three hours on 16 cores:

```sh
uv venv --python 3.12 && uv pip install numpy==2.5.5 pillow==13.0.0 opencv-python-headless==5.1.0.95 onnx==1.24.0
uv pip install torch==2.16.0 --index-url https://download.pytorch.org/whl/cpu
./fonts.sh
.venv/bin/python train.py reader
```

Every 1000 steps it writes `reader.pt`, to go on from with `--start`, and `reader-1000.onnx` and so
on, so the run can be stopped. The mean of a few late ones reads best:
`python mean.py ../../src/reader/stamp.onnx reader-13000.onnx reader-16000.onnx reader-17000.onnx`.

The weights in use took 17,000 steps in four runs. Each went on from the one before, and `draw.py`
got closer to real stamps in between. They are the mean of the last run at 2000, 5000 and 6000 of
its 6000 steps. One run from the start with today's drawings has not been tried.

`python draw.py lines.png` shows what the lines look like. `python photos.py FOLDER COUNT FIRST`
draws whole photos of cans and bags with their dates in `key.json`, to test the reader. Their
letters come from a font that is not in the training.

## What the numbers are

Input `x` is 1 x 3 x 32 x width, from 16 to 960 wide: red, green and blue of a line that is cut out
upright, minus the mean and divided by the contrast of its gray. Output `y` has a step for every 4
pixels, with the logarithms of the probabilities of nothing and of each letter in `CHARS`.

The weights are under the license of this repository, the fonts under the SIL Open Font License.
