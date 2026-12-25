[![make.fun · u-bryanphan-one-image-dog-pretending-it-never-touched-d6a9d5c1](https://make.fun/badge/u-bryanphan-one-image-dog-pretending-it-never-touched-d6a9d5c1.svg)](https://make.fun/bounty/u-bryanphan-one-image-dog-pretending-it-never-touched-d6a9d5c1?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-one-image-dog-pretending-it-never-touched-d6a9d5c1)
[![rank](https://make.fun/badge/u-bryanphan-one-image-dog-pretending-it-never-touched-d6a9d5c1/SamuraiCodeX/makefun-dog25/rank.svg)](https://make.fun/bounty/u-bryanphan-one-image-dog-pretending-it-never-touched-d6a9d5c1?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-one-image-dog-pretending-it-never-touched-d6a9d5c1)
[![reward](https://make.fun/badge/u-bryanphan-one-image-dog-pretending-it-never-touched-d6a9d5c1/SamuraiCodeX/makefun-dog25/reward.svg)](https://make.fun/bounty/u-bryanphan-one-image-dog-pretending-it-never-touched-d6a9d5c1?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-one-image-dog-pretending-it-never-touched-d6a9d5c1)

# The Sofa Exploded. I Was Elsewhere.

A golden retriever sits proudly at ground zero of a cushion-fluff detonation — torn throw pillows, stuffing still airborne, one puff balanced on his head — wearing the face of a dog who has never touched a sofa in his life. Rendered procedurally at 1024x1024 with a hand-rolled PNG encoder (node:zlib + CRC32) and a small shape rasterizer supersampled 2x, then box-downscaled. The fluff scatter uses a seeded PRNG, so every run produces the identical image.

## Run

Requires Node.js (stdlib only, no dependencies, no network). Deterministic:
every run writes the identical `entry.png`.

```sh
MAKEFUN_OUTPUT_DIR=/output node main.ts
```

Output is written to `$MAKEFUN_OUTPUT_DIR/entry.png` (defaults to `/output/entry.png`).
