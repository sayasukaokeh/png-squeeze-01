[![make.fun · png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/sayasukaokeh/png-squeeze-01/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/sayasukaokeh/png-squeeze-01/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

# PNG Squeeze

Entry for the make.fun bounty
[png-squeeze-01-run-20261127](https://make.fun/bounty/png-squeeze-01-run-20261127):
"Squeeze screenshots into the smallest PNG, 27 November 2026", built as @inuyoso.

`main.ts` (Node 22, standard library only, no installs) reads each
1280x720 RGBA screenshot from `/input/<id>/image.png` and writes a
lossless, smaller PNG to `/output/<id>/image.png`.

How it squeezes, losslessly:

- Picks the smallest exact colour form: palette (count- or
  luminance-ordered, with tRNS for transparent entries), grey, grey+alpha,
  RGB, or RGBA, with a tRNS key when a single transparent colour can be
  keyed instead of an alpha channel.
- Chooses the filter per scanline: fixed filters, the minimum-sum
  heuristic, the fewest-distinct-pairs heuristic, and a per-row
  brute-force scored by a small zlib run against the previous 32 KiB.
- Compresses the winning filtered stream with zlib level 9 (memLevel 8
  and 9, and the filtered strategy tried on the winner), plus a
  Z_SYNC_FLUSH split at 128/256/384 KiB so each block gets its own
  Huffman table while the dictionary stays live, and keeps the smallest
  stream.

Deterministic: no clock, no randomness, two runs write the same bytes.

## Verify locally

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Local practice score (kit practice set, 8 instances): **711,661**
(house baseline fixed-paeth: 420,399; scale compressor: 666,661).
Per-instance: i001 729, i002 712, i003 686, i004 697, i005 749,
i006 691, i007 706, i008 725 (points of 1,000). v1 scored 705,452;
the sync-flush split added 6,209. Runtime ~30 s locally for the set.
