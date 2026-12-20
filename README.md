# img-size

Zero-dependency Node CLI that audits a folder of images: real format,
pixel dimensions, megapixels, aspect ratio and file size for every
PNG / JPEG / GIF / WebP / BMP — read straight from the file header,
**without decoding a single pixel**. Oversized images get flagged so
you can catch the 4 MB hero image before it ships.

## Why

- Asset folders quietly accumulate oversized, misnamed or broken images.
  `identify` (ImageMagick) and friends need a native install; most npm
  options pull in a dependency tree. This is one small Node script,
  no dependencies, Node 18+.
- Header-only reads are fast: only the first bytes of each file are
  touched (at most a 1 MiB window to reach a JPEG's Start-Of-Frame),
  so auditing thousands of photos takes milliseconds.
- The format is sniffed from magic bytes, not the extension — a JPEG
  saved as `.png` is reported as JPEG and flagged `ext-mismatch`.
- Output is a Markdown table you can paste into a PR or issue, or
  `--json` for scripts and agents. `--check` turns it into a CI gate.

## Install

```sh
git clone https://github.com/regret-1029/img-size.git
cd img-size
node bin/img-size.js --help   # no npm install needed — zero dependencies
```

Or link it onto your PATH: `npm link` (then just `img-size ...`).

## Usage

```sh
img-size ./assets                                  # recursive audit, Markdown table
img-size --max-size 500KB --max-width 1600 ./public/img
img-size --check --max-size 500KB ./public/img     # exit 1 if anything is flagged (CI)
img-size --json --sort size ~/Pictures > audit.json
img-size --only-flagged ./assets                   # only the problems
```

| Option | Default | Meaning |
| --- | --- | --- |
| `--max-size <size>` | `2MiB` | flag files larger than this (`500KB`, `2MiB`, or bytes) |
| `--max-pixels <n>` | `12MP` | flag images over this many pixels (`12MP` or `8000000`) |
| `--max-width <px>` / `--max-height <px>` | off | flag images wider/taller than this |
| `--no-max-size` / `--no-max-pixels` | — | disable that threshold |
| `--sort name\|size\|pixels\|width` | `name` | row order (descending except name) |
| `--only-flagged` | — | print only flagged / unreadable rows |
| `--no-recursive` / `--max-depth <n>` | recursive | limit directory descent |
| `--json` | — | `{thresholds, summary, files[]}` instead of Markdown |
| `--check` | — | exit 1 when anything is flagged |

Exit codes: `0` clean (or no `--check`), `1` `--check` found flags,
`2` usage/IO error. Truncated or non-image files don't crash the run —
they appear as `⚠` rows with the reason.

## Example

Real output auditing a folder of 1080×1080 PNGs:

```sh
$ img-size --sort size onboarding_tour
```

| File | Format | Dimensions | MP | Aspect | Size | Flags |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| onboarding_tour/avatars.png | PNG | 1080×1080 | 1.17 | 1:1 | 1.7 MiB |  |
| onboarding_tour/artifact.png | PNG | 1080×1080 | 1.17 | 1:1 | 451 KiB |  |
| onboarding_tour/crons.png | PNG | 1080×1080 | 1.17 | 1:1 | 338 KiB |  |
| onboarding_tour/goals.png | PNG | 1080×1080 | 1.17 | 1:1 | 316 KiB |  |

**4 files** (PNG 4), 2.8 MiB total, 4.7 MP combined, 0 flagged, 0 unreadable.

## How it works

Each format stores its dimensions in a fixed header: PNG's IHDR chunk,
GIF's logical screen descriptor, BMP's DIB header (including top-down
negative heights and the old 12-byte core header), WebP's VP8/VP8L/VP8X
chunks. JPEG is the only one needing a walk: segments are skipped by
length until a Start-Of-Frame marker (SOF0 baseline, SOF2 progressive,
…) — DHT/DAC markers that look similar are explicitly excluded.

## Library use

```js
const { parseHeader, audit, collectFiles } = require('./lib/image.js');
parseHeader(fs.readFileSync('photo.jpg')); // { format:'JPEG', width, height, ... }
```

## Tests

```sh
npm test   # node:test, hand-built minimal headers for all 5 formats
```

## License

MIT
