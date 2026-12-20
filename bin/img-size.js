#!/usr/bin/env node
'use strict';

const { collectFiles, audit, sortRows, summarize, formatMarkdown, parseSize, parsePixels } = require('../lib/image.js');

const HELP = `img-size — batch image dimensions & oversized-image audit (header-only, no decoding)

Usage:
  img-size [options] <file-or-dir...>

Directories are scanned recursively for .png/.jpg/.jpeg/.gif/.webp/.bmp.
Format and dimensions come from the file header, so a misnamed file
(a JPEG saved as .png) is reported as what it really is.

Options:
  --max-size <size>    flag files larger than this   (default 2MiB; 500KB, 2MiB, bytes)
  --max-pixels <n>     flag images over this many pixels (default 12MP; 12MP or 8000000)
  --max-width <px>     flag images wider than this   (default off)
  --max-height <px>    flag images taller than this  (default off)
  --no-max-size        disable the size threshold
  --no-max-pixels      disable the pixel threshold
  --sort <key>         name | size | pixels | width  (default name)
  --only-flagged       print only flagged / unreadable rows
  --no-recursive       do not descend into subdirectories
  --max-depth <n>      limit directory descent depth
  --json               JSON {summary, files[]} instead of a Markdown table
  --check              exit 1 when anything is flagged (CI gate)
  -h, --help           this help

Exit: 0 = clean (or no --check), 1 = --check found flags, 2 = usage/IO error.

Examples:
  img-size ./assets
  img-size --max-size 500KB --max-width 1600 --check ./public/img
  img-size --json --sort size ~/Pictures/screenshots > audit.json
`;

function fail(msg) {
  process.stderr.write(`img-size: ${msg}\n`);
  process.exit(2);
}

function main(argv) {
  const inputs = [];
  const thresholds = { maxBytes: 2 * 1024 * 1024, maxPixels: 12e6, maxWidth: null, maxHeight: null };
  let json = false, check = false, onlyFlagged = false, recursive = true;
  let sort = 'name', maxDepth = Infinity;

  const need = (flag, v) => { if (v === undefined) fail(`${flag} needs a value`); return v; };
  const posInt = (flag, v) => {
    const n = Number(need(flag, v));
    if (!Number.isInteger(n) || n < 0) fail(`${flag} needs a non-negative integer`);
    return n;
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const eq = a.match(/^(--[a-z-]+)=(.*)$/);
    const flag = eq ? eq[1] : a;
    const val = () => (eq ? eq[2] : argv[++i]);
    try {
      switch (flag) {
        case '-h': case '--help': process.stdout.write(HELP); return;
        case '--json': json = true; break;
        case '--check': check = true; break;
        case '--only-flagged': onlyFlagged = true; break;
        case '--no-recursive': recursive = false; break;
        case '--max-size': thresholds.maxBytes = parseSize(need(flag, val())); break;
        case '--no-max-size': thresholds.maxBytes = null; break;
        case '--max-pixels': thresholds.maxPixels = parsePixels(need(flag, val())); break;
        case '--no-max-pixels': thresholds.maxPixels = null; break;
        case '--max-width': thresholds.maxWidth = posInt(flag, val()); break;
        case '--max-height': thresholds.maxHeight = posInt(flag, val()); break;
        case '--max-depth': maxDepth = posInt(flag, val()); break;
        case '--sort': {
          sort = need(flag, val());
          if (!['name', 'size', 'pixels', 'width'].includes(sort)) fail(`--sort must be name|size|pixels|width`);
          break;
        }
        case '--': inputs.push(...argv.slice(i + 1)); i = argv.length; break;
        default:
          if (flag.startsWith('-') && flag !== '-') fail(`unknown option ${flag} (see --help)`);
          inputs.push(a);
      }
    } catch (err) {
      fail(err.message);
    }
  }

  if (!inputs.length) fail('give at least one image file or directory (see --help)');

  let files;
  try {
    files = collectFiles(inputs, { recursive, maxDepth });
  } catch (err) {
    fail(err.message);
  }
  if (!files.length) fail('no image files found under the given path(s)');

  const rows = sortRows(audit(files, thresholds), sort);
  const summary = summarize(rows);
  const shown = onlyFlagged ? rows.filter((r) => r.flags.length) : rows;

  if (json) {
    process.stdout.write(JSON.stringify({ thresholds, summary, files: shown }, null, 2) + '\n');
  } else {
    process.stdout.write(formatMarkdown(shown, summary));
  }
  if (check && summary.flagged > 0) process.exit(1);
}

main(process.argv.slice(2));
