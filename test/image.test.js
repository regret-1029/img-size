'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const {
  parseHeader, collectFiles, audit, summarize, formatMarkdown,
  parseSize, parsePixels, humanBytes, aspect,
} = require('../lib/image.js');

// ---- minimal hand-built headers (no pixel data needed) ----

function png(width, height, bitDepth = 8, colorType = 6) {
  const buf = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = bitDepth;
  buf[25] = colorType;
  return buf;
}

function jpeg(width, height, { progressive = false, appSegments = 1 } = {}) {
  const parts = [Buffer.from([0xff, 0xd8])]; // SOI
  for (let s = 0; s < appSegments; s++) {
    const app = Buffer.alloc(2 + 16);
    app[0] = 0xff; app[1] = 0xe0 + s; // APPn
    app.writeUInt16BE(16, 2);
    app.write('JFIF\0', 4, 'ascii');
    parts.push(app);
  }
  // A DHT segment (FF C4) must not be mistaken for a SOF.
  const dht = Buffer.alloc(2 + 8);
  dht[0] = 0xff; dht[1] = 0xc4; dht.writeUInt16BE(8, 2);
  parts.push(dht);
  const sof = Buffer.alloc(2 + 9);
  sof[0] = 0xff; sof[1] = progressive ? 0xc2 : 0xc0;
  sof.writeUInt16BE(9, 2);
  sof[4] = 8; // precision
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  parts.push(sof, Buffer.from([0xff, 0xd9]));
  return Buffer.concat(parts);
}

function gif(width, height, version = '89a') {
  const buf = Buffer.alloc(13);
  buf.write(`GIF${version}`, 0, 'ascii');
  buf.writeUInt16LE(width, 6);
  buf.writeUInt16LE(height, 8);
  return buf;
}

function webpLossy(width, height) {
  const buf = Buffer.alloc(30);
  buf.write('RIFF', 0, 'ascii'); buf.write('WEBP', 8, 'ascii');
  buf.write('VP8 ', 12, 'ascii');
  buf[23] = 0x9d; buf[24] = 0x01; buf[25] = 0x2a;
  buf.writeUInt16LE(width & 0x3fff, 26);
  buf.writeUInt16LE(height & 0x3fff, 28);
  return buf;
}

function webpLossless(width, height) {
  const buf = Buffer.alloc(25);
  buf.write('RIFF', 0, 'ascii'); buf.write('WEBP', 8, 'ascii');
  buf.write('VP8L', 12, 'ascii');
  buf[20] = 0x2f;
  buf.writeUInt32LE(((height - 1) << 14) | (width - 1), 21);
  return buf;
}

function webpExtended(width, height) {
  const buf = Buffer.alloc(30);
  buf.write('RIFF', 0, 'ascii'); buf.write('WEBP', 8, 'ascii');
  buf.write('VP8X', 12, 'ascii');
  buf.writeUIntLE(width - 1, 24, 3);
  buf.writeUIntLE(height - 1, 27, 3);
  return buf;
}

function bmp(width, height, { core = false } = {}) {
  const buf = Buffer.alloc(54);
  buf.write('BM', 0, 'ascii');
  if (core) {
    buf.writeUInt32LE(12, 14);
    buf.writeUInt16LE(width, 18);
    buf.writeUInt16LE(height, 20);
  } else {
    buf.writeUInt32LE(40, 14);
    buf.writeInt32LE(width, 18);
    buf.writeInt32LE(height, 22);
  }
  return buf;
}

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'img-size-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// ---- header parsing ----

test('PNG: dimensions, bit depth, color type', () => {
  assert.deepEqual(parseHeader(png(1920, 1080)), {
    format: 'PNG', width: 1920, height: 1080, bitDepth: 8, colorType: 6,
  });
});

test('JPEG: walks APPn + DHT segments to SOF0', () => {
  const info = parseHeader(jpeg(4032, 3024, { appSegments: 3 }));
  assert.equal(info.format, 'JPEG');
  assert.equal(info.width, 4032);
  assert.equal(info.height, 3024);
  assert.equal(info.progressive, false);
});

test('JPEG: progressive SOF2 is recognised', () => {
  assert.equal(parseHeader(jpeg(800, 600, { progressive: true })).progressive, true);
});

test('GIF: 87a and 89a', () => {
  assert.deepEqual(parseHeader(gif(320, 240)), { format: 'GIF', width: 320, height: 240, version: '89a' });
  assert.equal(parseHeader(gif(1, 1, '87a')).version, '87a');
});

test('WebP: lossy, lossless and extended variants', () => {
  assert.deepEqual(parseHeader(webpLossy(1280, 720)),
    { format: 'WebP', width: 1280, height: 720, variant: 'lossy' });
  assert.deepEqual(parseHeader(webpLossless(17, 9)),
    { format: 'WebP', width: 17, height: 9, variant: 'lossless' });
  assert.deepEqual(parseHeader(webpExtended(4000, 3000)),
    { format: 'WebP', width: 4000, height: 3000, variant: 'extended' });
});

test('BMP: info header, top-down negative height, core header', () => {
  assert.equal(parseHeader(bmp(640, 480)).width, 640);
  const topDown = parseHeader(bmp(640, -480));
  assert.equal(topDown.height, 480);
  assert.equal(topDown.topDown, true);
  assert.deepEqual(parseHeader(bmp(16, 16, { core: true })), { format: 'BMP', width: 16, height: 16 });
});

test('truncated and non-image inputs throw readable errors', () => {
  assert.throws(() => parseHeader(Buffer.alloc(0)), /empty/);
  assert.throws(() => parseHeader(png(10, 10).subarray(0, 12)), /truncated PNG/);
  assert.throws(() => parseHeader(Buffer.from([0xff, 0xd8, 0xff, 0xd9])), /no JPEG SOF/);
  assert.throws(() => parseHeader(Buffer.from('hello world, not an image')), /unrecognized/);
  assert.throws(() => parseHeader(webpLossy(10, 10).subarray(0, 24)), /truncated WebP/);
});

// ---- thresholds & formatting helpers ----

test('parseSize / parsePixels accept human units', () => {
  assert.equal(parseSize('500KB'), 500_000);
  assert.equal(parseSize('2MiB'), 2 * 1024 * 1024);
  assert.equal(parseSize('1048576'), 1048576);
  assert.throws(() => parseSize('lots'), /invalid size/);
  assert.equal(parsePixels('12MP'), 12e6);
  assert.equal(parsePixels('8000000'), 8e6);
  assert.throws(() => parsePixels('huge'), /invalid pixel/);
});

test('humanBytes and aspect', () => {
  assert.equal(humanBytes(512), '512 B');
  assert.equal(humanBytes(1536), '1.5 KiB');
  assert.equal(humanBytes(5 * 1024 * 1024), '5.0 MiB');
  assert.equal(aspect(1920, 1080), '16:9');
  assert.equal(aspect(1000, 333), '3.00');
});

// ---- directory audit ----

test('collectFiles recurses, skips dot-dirs and non-images', (t) => {
  const dir = tmpDir(t);
  fs.mkdirSync(path.join(dir, 'sub'));
  fs.mkdirSync(path.join(dir, '.git'));
  fs.writeFileSync(path.join(dir, 'a.png'), png(100, 50));
  fs.writeFileSync(path.join(dir, 'sub', 'b.jpg'), jpeg(200, 100));
  fs.writeFileSync(path.join(dir, '.git', 'c.png'), png(1, 1));
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'not an image');
  const files = collectFiles([dir]);
  assert.deepEqual(files.map((f) => path.basename(f)), ['a.png', 'b.jpg']);
  assert.equal(collectFiles([dir], { recursive: false }).length, 1);
  // An explicitly named file is taken even with a foreign extension.
  assert.deepEqual(collectFiles([path.join(dir, 'notes.txt')]), [path.join(dir, 'notes.txt')]);
});

test('audit flags oversized, over-pixel, ext-mismatch and unreadable', (t) => {
  const dir = tmpDir(t);
  const big = path.join(dir, 'big.png');
  fs.writeFileSync(big, Buffer.concat([png(6000, 4000), Buffer.alloc(3000)])); // 24 MP
  const misnamed = path.join(dir, 'actually-jpeg.png');
  fs.writeFileSync(misnamed, jpeg(800, 600));
  const broken = path.join(dir, 'broken.gif');
  fs.writeFileSync(broken, Buffer.from('GIF89a')); // truncated
  const fine = path.join(dir, 'fine.webp');
  fs.writeFileSync(fine, webpLossless(64, 64));

  const rows = audit([big, misnamed, broken, fine],
    { maxBytes: 1024, maxPixels: 12e6, maxWidth: 4000, maxHeight: null });
  const byName = Object.fromEntries(rows.map((r) => [path.basename(r.path), r]));
  assert.ok(byName['big.png'].flags.some((f) => f.startsWith('size>')));
  assert.ok(byName['big.png'].flags.some((f) => f.startsWith('pixels>')));
  assert.ok(byName['big.png'].flags.some((f) => f.startsWith('width>')));
  assert.equal(byName['big.png'].megapixels, 24);
  assert.ok(byName['actually-jpeg.png'].flags.some((f) => f.startsWith('ext-mismatch')));
  assert.equal(byName['actually-jpeg.png'].format, 'JPEG');
  assert.match(byName['broken.gif'].error, /truncated GIF/);
  assert.deepEqual(byName['fine.webp'].flags, []);

  const summary = summarize(rows);
  assert.equal(summary.files, 4);
  assert.equal(summary.unreadable, 1);
  assert.equal(summary.flagged, 3);
  assert.deepEqual(summary.byFormat, { PNG: 1, JPEG: 1, WebP: 1 });

  const md = formatMarkdown(rows, summary);
  assert.match(md, /\| File \| Format \| Dimensions \|/);
  assert.match(md, /6000×4000/);
  assert.match(md, /\*\*4 files\*\*/);
});

// ---- CLI end to end ----

test('CLI: markdown table, --json, --check exit codes', (t) => {
  const dir = tmpDir(t);
  fs.writeFileSync(path.join(dir, 'hero.png'),
    Buffer.concat([png(2400, 1350), Buffer.alloc(5000)]));
  fs.writeFileSync(path.join(dir, 'icon.gif'), gif(32, 32));
  const bin = path.join(__dirname, '..', 'bin', 'img-size.js');

  const md = execFileSync(process.execPath, [bin, dir], { encoding: 'utf8' });
  assert.match(md, /2400×1350/);
  assert.match(md, /2 files/);

  const json = JSON.parse(execFileSync(process.execPath,
    [bin, '--json', '--sort', 'size', dir], { encoding: 'utf8' }));
  assert.equal(json.summary.files, 2);
  assert.equal(json.files[0].format, 'PNG'); // largest first

  // --check fails (exit 1) when a threshold is breached, passes otherwise.
  assert.throws(
    () => execFileSync(process.execPath, [bin, '--check', '--max-size', '1KB', dir], { encoding: 'utf8' }),
    (err) => err.status === 1,
  );
  execFileSync(process.execPath, [bin, '--check', '--max-size', '10MB', dir], { encoding: 'utf8' });

  // Usage errors exit 2.
  assert.throws(
    () => execFileSync(process.execPath, [bin, '--nope'], { encoding: 'utf8' }),
    (err) => err.status === 2,
  );
});
