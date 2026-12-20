'use strict';

// Zero-dependency image header parsing. Pixels are never decoded:
// every format below stores its dimensions in a fixed header (JPEG
// needs a short marker walk to its Start-Of-Frame segment).

const fs = require('node:fs');
const path = require('node:path');

const HEADER_WINDOW = 1024 * 1024; // 1 MiB is plenty to reach a JPEG SOF
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp']);
const EXT_FORMAT = {
  '.png': 'PNG', '.jpg': 'JPEG', '.jpeg': 'JPEG',
  '.gif': 'GIF', '.webp': 'WebP', '.bmp': 'BMP',
};

class HeaderError extends Error {}

function need(buf, n, what) {
  if (buf.length < n) throw new HeaderError(`truncated ${what} header (${buf.length} bytes)`);
}

function parsePng(buf) {
  need(buf, 26, 'PNG');
  if (buf.toString('ascii', 12, 16) !== 'IHDR') throw new HeaderError('PNG without IHDR first chunk');
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (!width || !height) throw new HeaderError('PNG with zero dimension');
  return { format: 'PNG', width, height, bitDepth: buf[24], colorType: buf[25] };
}

const SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7,
  0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]); // excludes 0xc4 (DHT), 0xc8 (JPG), 0xcc (DAC)

function parseJpeg(buf) {
  let off = 2; // past SOI (FF D8)
  while (off < buf.length) {
    if (buf[off] !== 0xff) throw new HeaderError(`JPEG marker expected at offset ${off}`);
    // Skip 0xFF padding bytes before the actual marker code.
    let i = off + 1;
    while (i < buf.length && buf[i] === 0xff) i++;
    if (i >= buf.length) break;
    const marker = buf[i];
    off = i + 1;
    if (marker === 0xd9) break; // EOI
    if (marker === 0xda) throw new HeaderError('JPEG scan data before any SOF segment');
    // Standalone markers carry no length: TEM, RST0-7, SOI.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    need(buf, off + 2, 'JPEG');
    const len = buf.readUInt16BE(off); // includes its own 2 bytes
    if (len < 2) throw new HeaderError('JPEG segment with invalid length');
    if (SOF_MARKERS.has(marker)) {
      need(buf, off + 7, 'JPEG SOF');
      const height = buf.readUInt16BE(off + 3);
      const width = buf.readUInt16BE(off + 5);
      if (!width || !height) throw new HeaderError('JPEG with zero dimension');
      return {
        format: 'JPEG', width, height,
        bitDepth: buf[off + 2],
        progressive: marker === 0xc2,
      };
    }
    off += len;
  }
  throw new HeaderError('no JPEG SOF segment found (truncated file or header beyond 1 MiB)');
}

function parseGif(buf) {
  need(buf, 10, 'GIF');
  const width = buf.readUInt16LE(6);
  const height = buf.readUInt16LE(8);
  if (!width || !height) throw new HeaderError('GIF with zero dimension');
  return { format: 'GIF', width, height, version: buf.toString('ascii', 3, 6) };
}

function parseWebp(buf) {
  need(buf, 21, 'WebP');
  const kind = buf.toString('ascii', 12, 16);
  if (kind === 'VP8X') {
    need(buf, 30, 'WebP VP8X');
    const width = 1 + buf.readUIntLE(24, 3);
    const height = 1 + buf.readUIntLE(27, 3);
    return { format: 'WebP', width, height, variant: 'extended' };
  }
  if (kind === 'VP8L') {
    need(buf, 25, 'WebP VP8L');
    if (buf[20] !== 0x2f) throw new HeaderError('WebP VP8L without 0x2f signature');
    const bits = buf.readUInt32LE(21);
    const width = 1 + (bits & 0x3fff);
    const height = 1 + ((bits >> 14) & 0x3fff);
    return { format: 'WebP', width, height, variant: 'lossless' };
  }
  if (kind === 'VP8 ') {
    need(buf, 30, 'WebP VP8');
    if (buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) {
      throw new HeaderError('WebP VP8 without frame magic 9d 01 2a');
    }
    const width = buf.readUInt16LE(26) & 0x3fff;
    const height = buf.readUInt16LE(28) & 0x3fff;
    if (!width || !height) throw new HeaderError('WebP with zero dimension');
    return { format: 'WebP', width, height, variant: 'lossy' };
  }
  throw new HeaderError(`unknown WebP chunk "${kind}"`);
}

function parseBmp(buf) {
  need(buf, 18, 'BMP');
  const dibSize = buf.readUInt32LE(14);
  if (dibSize === 12) { // BITMAPCOREHEADER: 16-bit dimensions
    need(buf, 22, 'BMP core');
    const width = buf.readUInt16LE(18);
    const height = buf.readUInt16LE(20);
    if (!width || !height) throw new HeaderError('BMP with zero dimension');
    return { format: 'BMP', width, height };
  }
  if (dibSize >= 40) { // BITMAPINFOHEADER and later: signed 32-bit
    need(buf, 26, 'BMP');
    const width = buf.readInt32LE(18);
    const rawHeight = buf.readInt32LE(22);
    if (!width || !rawHeight) throw new HeaderError('BMP with zero dimension');
    // Negative height means top-down row order, not a negative size.
    return { format: 'BMP', width: Math.abs(width), height: Math.abs(rawHeight), topDown: rawHeight < 0 };
  }
  throw new HeaderError(`unsupported BMP DIB header size ${dibSize}`);
}

/** Parse dimensions from a buffer holding (at least) the file header. */
function parseHeader(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) throw new HeaderError('empty file');
  if (buf.length >= 8 &&
      buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
      buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) {
    return parsePng(buf);
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xd8) return parseJpeg(buf);
  if (buf.length >= 6 && (buf.toString('ascii', 0, 6) === 'GIF87a' || buf.toString('ascii', 0, 6) === 'GIF89a')) {
    return parseGif(buf);
  }
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    return parseWebp(buf);
  }
  if (buf.length >= 2 && buf[0] === 0x42 && buf[1] === 0x4d) return parseBmp(buf); // "BM"
  throw new HeaderError('unrecognized image format (not PNG/JPEG/GIF/WebP/BMP)');
}

/** Read only the header window of a file; size comes from stat. */
function inspectFile(file) {
  const stat = fs.statSync(file);
  const fd = fs.openSync(file, 'r');
  let buf;
  try {
    const toRead = Math.min(stat.size, HEADER_WINDOW);
    buf = Buffer.alloc(toRead);
    fs.readSync(fd, buf, 0, toRead, 0);
  } finally {
    fs.closeSync(fd);
  }
  const info = parseHeader(buf);
  return { path: file, bytes: stat.size, ...info };
}

/** Expand files/directories into a sorted image-file list. */
function collectFiles(inputs, { recursive = true, maxDepth = Infinity } = {}) {
  const out = [];
  const walk = (p, depth) => {
    const stat = fs.statSync(p); // throws with a clear ENOENT for the caller
    if (stat.isFile()) { out.push(p); return; }
    if (!stat.isDirectory()) return;
    if (depth > 0 && !recursive) return;
    if (depth > maxDepth) return;
    for (const name of fs.readdirSync(p).sort()) {
      if (name.startsWith('.')) continue; // skip .git and friends
      const child = path.join(p, name);
      let childStat;
      try { childStat = fs.statSync(child); } catch { continue; }
      if (childStat.isDirectory()) walk(child, depth + 1);
      else if (childStat.isFile() && IMAGE_EXTS.has(path.extname(name).toLowerCase())) out.push(child);
    }
  };
  for (const input of inputs) walk(input, 0);
  return out;
}

const SIZE_UNITS = { B: 1, KB: 1e3, MB: 1e6, GB: 1e9, KIB: 1024, MIB: 1024 ** 2, GIB: 1024 ** 3, K: 1024, M: 1024 ** 2 };

/** "500KB" / "2MiB" / "1048576" -> bytes. Bare numbers are bytes. */
function parseSize(text) {
  const m = String(text).trim().match(/^([\d.]+)\s*([a-z]*)$/i);
  if (!m) throw new Error(`invalid size "${text}" (try 500KB, 2MiB, 1048576)`);
  const unit = (m[2] || 'B').toUpperCase();
  if (!(unit in SIZE_UNITS)) throw new Error(`unknown size unit in "${text}" (KB/MB/GB/KiB/MiB)`);
  return Math.round(parseFloat(m[1]) * SIZE_UNITS[unit]);
}

/** "12MP" / "8000000" -> pixel count. */
function parsePixels(text) {
  const m = String(text).trim().match(/^([\d.]+)\s*(mp|m|k)?$/i);
  if (!m) throw new Error(`invalid pixel count "${text}" (try 12MP or 8000000)`);
  const mult = !m[2] ? 1 : m[2].toLowerCase() === 'k' ? 1e3 : 1e6;
  return Math.round(parseFloat(m[1]) * mult);
}

function humanBytes(n) {
  if (n < 1024) return `${n} B`;
  const units = ['KiB', 'MiB', 'GiB'];
  let v = n;
  let u = -1;
  do { v /= 1024; u++; } while (v >= 1024 && u < units.length - 1);
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${units[u]}`;
}

function gcd(a, b) { return b ? gcd(b, a % b) : a; }

function aspect(width, height) {
  const g = gcd(width, height) || 1;
  const rw = width / g;
  const rh = height / g;
  // Only show a reduced ratio when it stays readable (1920x1080 -> 16:9).
  return rw <= 32 && rh <= 32 ? `${rw}:${rh}` : (width / height).toFixed(2);
}

/**
 * Inspect every file and flag oversized / mismatched / unreadable ones.
 * thresholds: { maxBytes, maxPixels, maxWidth, maxHeight } (null = off).
 */
function audit(files, thresholds = {}) {
  const { maxBytes = null, maxPixels = null, maxWidth = null, maxHeight = null } = thresholds;
  return files.map((file) => {
    let info;
    try {
      info = inspectFile(file);
    } catch (err) {
      let bytes = null;
      try { bytes = fs.statSync(file).size; } catch { /* keep null */ }
      return { path: file, bytes, format: null, width: null, height: null, error: err.message, flags: ['unreadable'] };
    }
    const pixels = info.width * info.height;
    const flags = [];
    if (maxBytes != null && info.bytes > maxBytes) flags.push(`size>${humanBytes(maxBytes)}`);
    if (maxPixels != null && pixels > maxPixels) flags.push(`pixels>${(maxPixels / 1e6).toFixed(1)}MP`);
    if (maxWidth != null && info.width > maxWidth) flags.push(`width>${maxWidth}`);
    if (maxHeight != null && info.height > maxHeight) flags.push(`height>${maxHeight}`);
    const expected = EXT_FORMAT[path.extname(file).toLowerCase()];
    if (expected && expected !== info.format) flags.push(`ext-mismatch(.${expected.toLowerCase()}≠${info.format})`);
    return {
      ...info,
      pixels,
      megapixels: +(pixels / 1e6).toFixed(2),
      aspect: aspect(info.width, info.height),
      flags,
    };
  });
}

function sortRows(rows, key) {
  const by = {
    name: (a, b) => a.path.localeCompare(b.path),
    size: (a, b) => (b.bytes || 0) - (a.bytes || 0),
    pixels: (a, b) => (b.pixels || 0) - (a.pixels || 0),
    width: (a, b) => (b.width || 0) - (a.width || 0),
  }[key] || null;
  return by ? [...rows].sort(by) : rows;
}

function summarize(rows) {
  const ok = rows.filter((r) => !r.error);
  return {
    files: rows.length,
    readable: ok.length,
    unreadable: rows.length - ok.length,
    flagged: rows.filter((r) => r.flags.length).length,
    totalBytes: rows.reduce((s, r) => s + (r.bytes || 0), 0),
    totalPixels: ok.reduce((s, r) => s + r.pixels, 0),
    byFormat: ok.reduce((acc, r) => ((acc[r.format] = (acc[r.format] || 0) + 1), acc), {}),
  };
}

function mdCell(text) {
  return String(text).replace(/\|/g, '\\|');
}

function formatMarkdown(rows, summary) {
  const lines = [
    '| File | Format | Dimensions | MP | Aspect | Size | Flags |',
    '| --- | --- | ---: | ---: | ---: | ---: | --- |',
  ];
  for (const r of rows) {
    if (r.error) {
      lines.push(`| ${mdCell(r.path)} | ? | — | — | — | ${r.bytes == null ? '—' : humanBytes(r.bytes)} | ⚠ ${mdCell(r.error)} |`);
    } else {
      lines.push(
        `| ${mdCell(r.path)} | ${r.format} | ${r.width}×${r.height} | ${r.megapixels} | ${r.aspect} | ${humanBytes(r.bytes)} | ${r.flags.length ? '⚠ ' + r.flags.join(', ') : ''} |`,
      );
    }
  }
  const formats = Object.entries(summary.byFormat).map(([k, v]) => `${k} ${v}`).join(', ') || 'none';
  lines.push(
    '',
    `**${summary.files} files** (${formats}), ${humanBytes(summary.totalBytes)} total, ` +
    `${(summary.totalPixels / 1e6).toFixed(1)} MP combined, ` +
    `${summary.flagged} flagged, ${summary.unreadable} unreadable.`,
  );
  return lines.join('\n') + '\n';
}

module.exports = {
  parseHeader, inspectFile, collectFiles, audit, sortRows, summarize,
  formatMarkdown, parseSize, parsePixels, humanBytes, aspect, HeaderError,
};
