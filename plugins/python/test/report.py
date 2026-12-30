# SPDX-License-Identifier: AGPL-3.0-or-later
#
# A file for the person, made with numpy, scipy, and shapely, and lines printed one after the other.

import csv
import time

import numpy as np
from kipy import KiCad
from scipy.optimize import brentq
from shapely.geometry import LineString

board = KiCad().get_board()
lengths = []
for n, t in enumerate(board.get_tracks()[:50]):
    lengths.append(LineString([(t.start.x, t.start.y), (t.end.x, t.end.y)]).length)
    if n % 10 == 0:
        print("track", n, flush=True)
        time.sleep(0.05)
with open("lengths.csv", "w", newline="") as f:
    csv.writer(f).writerows([["mm"], *[[round(v / 1e6, 3)] for v in lengths]])
print("mean", round(float(np.mean(lengths)) / 1e6, 3))
print("root", round(brentq(lambda x: x * x - 2, 0, 2), 6))
