# img-size skill

Batch-audit image folders: real format, dimensions, megapixels, size,
and oversized/misnamed/broken flags — header-only, no pixel decoding,
zero dependencies (Node 18+).

## When to use
- "Which images in this folder are too big / too high-res to ship?"
- Checking asset dimensions before a release or PR; paste the Markdown
  table straight into the PR description.
- Verifying a file is really the format its extension claims
  (JPEG-saved-as-.png shows up as `ext-mismatch`).
- Feeding structured image evidence to a script or another agent
  (`--json`).

## Commands
```sh
node bin/img-size.js ./assets                       # recursive Markdown audit
node bin/img-size.js --max-size 500KB --max-width 1600 --only-flagged ./public/img
node bin/img-size.js --check --max-size 500KB ./public/img   # CI gate, exit 1 on flags
node bin/img-size.js --json --sort size ~/Pictures > audit.json
```

Notes: defaults flag files over 2 MiB or 12 MP; `--no-max-size` /
`--no-max-pixels` disable a threshold. Formats: PNG/JPEG/GIF/WebP/BMP,
sniffed from magic bytes. Truncated/non-image files become `⚠` rows,
they don't abort the run. Exit 2 = bad flag or missing path. It never
modifies files — report the flagged list and let the user decide what
to compress or resize.
