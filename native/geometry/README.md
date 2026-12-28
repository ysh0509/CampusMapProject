# Experimental C++ geometry kernel (not a production dependency)

The optimized JavaScript generator remains the supported implementation. This
C++17/N-API experiment moves the segment tree and intersection collector into a
native addon, but keeps validation, candidate assembly, proximity rules, public
output, progress and event-loop yielding in JavaScript. It is not loaded by the
production server and the server does not require a compiler or a binary.

## Reproduce

From the repository root, on Linux with a C++17 compiler and Node N-API headers:

```sh
cmake -S native/geometry -B /tmp/campus-geometry -DCMAKE_BUILD_TYPE=Release \
  -DNODE_INCLUDE_DIR=/path/to/node/include
cmake --build /tmp/campus-geometry
node native/geometry/benchmark.mjs /tmp/campus-geometry/campus_geometry.node
```

Headers must include `node_api.h`. For example GCC can compile directly:

```sh
g++ -O3 -std=c++17 -shared -fPIC -fno-fast-math -ffp-contract=off \
  -DNAPI_VERSION=8 -DNODE_GYP_MODULE_NAME=campus_geometry \
  -I/path/to/node/include native/geometry/intersections.cc \
  -o /tmp/campus_geometry.node
node native/geometry/benchmark.mjs /tmp/campus_geometry.node
```

Never enable fast math or FMA contraction: geometric acceptance thresholds
must retain the JavaScript expression order. The harness substitutes only two
functions in a temporary copy of the JS module, adds explicit native kernel
disposal before intersection expansion, and compares complete public results.
It does not alter the real server. Set `CAMPUS_GEOMETRY_SOURCE` to an immutable
copy of the baseline module when reproducing prior measurements.

## Results, 2026-12-28

Node v24.24.0 (N-API 10 runtime, N-API 8 addon), Linux x86_64, GCC 14.2.0.
Baseline SHA256 is recorded in the complete raw samples file
[`results/cpp-vs-js-20261228.json`](results/cpp-vs-js-20261228.json).
600 sync and async fixtures, plus 900 long/near-parallel/dense sync fixtures:
complete output equality (including deterministic ordering). Invalid native
handle/index/input and use after disposal are rejected.

Seven alternating in-process samples per method per fixture, median ms:

| Synthetic input | JS sync | C++ sync | JS async | C++ async |
|---|---:|---:|---:|---:|
| Sparse 60 paths × 12 points | 4.77 | 4.35 | 5.13 | 5.37 |
| Sparse 200 × 15 | 21.00 | 16.87 | 24.71 | 22.39 |
| Sparse 350 × 20 | 67.15 | 57.27 | 60.83 | 50.29 |
| 30 × 30 crossing grid | 24.54 | 27.92 | 16.25 | 15.75 |
| 120 × 120 crossing grid | 305.51 | 322.01 | 319.25 | 304.47 |

The timed calls include input validation, native marshal/build/collect/unmarshal,
expansion, candidate indexing and full output assembly, but not JSON encoding or
database/network I/O. Deep equality is performed after each timed call.

Three independent Node processes per mode/fixture (median peak RSS, KiB):
sparse 350×20 JS 67,708 vs C++ 66,616; crossing grid 120×120 JS 89,860 vs
C++ 90,128. Median module import was ~0.93–1.51 ms JS versus ~1.53–1.99 ms
with native import. Cold whole-generation measurements are also in the JSON.
RSS includes fixture creation, Node/runtime and the addon; it is not native
allocation size or production container memory.

**Decision:** do not replace the supported JS path. Moderate sparse speedups
do not generalize to small async or dense synchronous work, and the dense
payload (31,451,442 bytes when encoded) dominates. A native binary would add
compiler, platform, packaging, ABI and maintenance risk. This experiment is
retained for reproducing measurements, not as an unverified runtime optimization.
Actual campus traffic/data was not available; no production SLA is inferred.

## Better optimization: proximity index in JavaScript

The subsequent production change (`server/outdoor-candidate-generator.mjs`)
replaces the string-keyed grid and generators with nested numeric maps and
chronological arrays, no longer duplicates indexed items in the full scan
array, and safely stops scanning a bucket once all remaining entries are later
than the currently earliest match. It preserves original geodesic calculations
and merge priorities, including duplicate path IDs, signed-zero/tiny-radius
fallback, and async progress. No native execution is required.

Measured against the same optimized JS baseline as above:

| Synthetic input | Previous sync | New sync | Previous async | New async |
|---|---:|---:|---:|---:|
| Sparse 60×12 | 5.06 | 1.72 | 5.41 | 1.88 |
| Sparse 200×15 | 21.68 | 10.23 | 22.22 | 8.72 |
| Sparse 350×20 | 56.17 | 25.44 | 62.00 | 25.95 |
| 30×30 crossing grid | 15.35 | 5.94 | 15.77 | 5.77 |
| 120×120 crossing grid | 318.35 | 117.01 | 290.08 | 111.50 |

Peak RSS (median of three isolated process runs) for 120×120 crossing grid
90,064 → 75,132 KiB (-16.6%); encoded output remained exactly 31,451,442
bytes. 600 fixture pairs (sync and async), 900 long/dense fixtures, and 30
boundary/progress fixtures all produced the exact same results; the original
generator and routing candidate performance tests passed 18/18.

Run against a preserved baseline module:

```sh
git show <baseline-commit>:server/outdoor-candidate-generator.mjs > /tmp/baseline.mjs
node database/tests/proximity-index-benchmark.mjs /tmp/baseline.mjs
node --test database/tests/phase4-outdoor-generator.test.mjs \
  database/tests/routing-candidate-performance.test.mjs
```

Raw samples, source hashes, cold timings and peak RSS:
[`../../database/tests/proximity-index-benchmark-results.json`](../../database/tests/proximity-index-benchmark-results.json).
The first native comparison was also repeated:
[`results/cpp-vs-js-20261228-repeat.json`](results/cpp-vs-js-20261228-repeat.json).
One repetition reduced dense sync time versus JS by ~5%, another increased it
by ~5%; dense async also varied from a ~5% reduction to a slight increase.
This confirms that native integration is not currently justified by dense
workload performance.

The C++ experiment was then tested against the **new** production JS index
(same source hash as the candidate in the proximity-index result):

| Synthetic input | New JS sync | C++ sync | New JS async | C++ async |
|---|---:|---:|---:|---:|
| Sparse 60×12 | 1.66 | 1.34 | 2.09 | 1.38 |
| Sparse 200×15 | 10.49 | 6.77 | 11.18 | 10.86 |
| Sparse 350×20 | 27.68 | 17.34 | 27.67 | 17.25 |
| 30×30 crossing grid | 6.73 | 5.58 | 6.75 | 6.64 |
| 120×120 crossing grid | 113.59 | 113.43 | 135.34 | 116.48 |

600 sync/async and 900 dense fixtures remained exact. Peak RSS for 350×20
66,848 → 61,972 KiB and for 120×120 grid 75,252 → 71,448 KiB, with import
~1.06–1.37 → 1.64–1.88 ms. Raw evidence:
[`results/cpp-vs-new-js-20261228.json`](results/cpp-vs-new-js-20261228.json).

The sparse 350×20 improvement is about 10 ms; dense synchronous improvement
was effectively zero. In the absence of representative operational traffic,
these absolute savings do not justify production packaging, deployment and
binary-support requirements. Revisit only if measured real-data geometry
latency remains a bottleneck after the JS data-layout improvements.
