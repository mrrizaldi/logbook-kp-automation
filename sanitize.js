/**
 * sanitize.js — make text survive the MIS logbook field intact.
 *
 * The server rewrites the kegiatan column before storing it. Measured against
 * 35 stored entries (33 from the previous KP period + 2 from this one):
 *
 *   selamat   : A-Z a-z 0-9 spasi -
 *   dibuang   : , . : " ( )        → diganti spasi oleh server
 *   belum diuji: / % ' ; ! ? = # @ _ + dan lainnya
 *
 * Rather than let the server blank them, unsafe characters are mapped to safe
 * equivalents here, so the stored sentence still reads as a sentence.
 */
'use strict';

const FORBIDDEN_RE = /\b(select|insert|update|delete|drop|union)\b/gi;

/** Everything the server is known to keep. */
const SAFE_RE = /[A-Za-z0-9 \-]/;

/** Ordered: longer or more specific replacements first. */
const MAP = [
  [/&/g,            ' dan '],   // server keeps nothing useful; their JS only fixed the first
  [/%/g,            ' persen'],
  [/\s*[.]\s*/g,    ' - '],     // sentence boundary stays visible: "-" survives
  [/\s*[,;:]\s*/g,  ' '],       // pauses become plain spaces, same as the server would do
  [/["'`“”‘’]/g,    ''],        // quotes vanish server-side anyway; drop cleanly
  [/[()\[\]{}]/g,   ' '],       // brackets vanish server-side; keep the words apart
  [/[\r\n\t]+/g,    ' '],
];

/** Layer 1 — reject, never repair: these silently prevent the row from saving. */
function findForbiddenWords(text) {
  return [...new Set((text.match(FORBIDDEN_RE) || []).map(w => w.toLowerCase()))];
}

/**
 * Layer 2 — normalise into the server's safe alphabet.
 * @returns {{text: string, mapped: string[], stripped: string[]}}
 */
function normalise(input) {
  let t = String(input);
  const mapped = [];
  for (const [re, to] of MAP) {
    if (re.test(t)) mapped.push(...new Set(t.match(re) || []));
    t = t.replace(re, to);
  }

  // Anything still outside the safe alphabet was never measured — replace with
  // a space and report it, so an unknown character shows up in the log rather
  // than silently reaching the server.
  const stripped = [];
  t = [...t].map(ch => {
    if (SAFE_RE.test(ch)) return ch;
    stripped.push(ch);
    return ' ';
  }).join('');

  t = t.replace(/ {2,}/g, ' ').replace(/(\s-\s)+$/, '').trim();
  return { text: t, mapped, stripped: [...new Set(stripped)] };
}

/** Full gate used right before sending. Throws on forbidden words. */
function prepare(input) {
  const bad = findForbiddenWords(input);
  if (bad.length) {
    throw new Error(`Teks memuat kata yang membuat data TIDAK TERSIMPAN `
      + `(filter server): ${bad.join(', ')}. Tulis ulang kalimatnya.`);
  }
  const out = normalise(input);
  if (!out.text) throw new Error('Teks kosong setelah normalisasi');
  if (out.text.length > 4000) throw new Error(`Teks ${out.text.length} karakter, batas 4000`);
  return out;
}

function selfTest() {
  const assert = require('assert');
  assert.deepStrictEqual(findForbiddenWords('melakukan Update dan DELETE'), ['update', 'delete']);
  assert.deepStrictEqual(findForbiddenWords('memperbarui data'), []);

  const a = normalise('Satu hal, dua hal. Tiga hal.');
  assert.strictEqual(a.text, 'Satu hal dua hal - Tiga hal', 'koma jadi spasi, titik jadi -');

  const b = normalise('meta tag (og:image) dan "Coming Soon" 100% siap');
  assert.strictEqual(b.text, 'meta tag og image dan Coming Soon 100 persen siap');

  const c = normalise('a & b & c');
  assert.strictEqual(c.text, 'a dan b dan c', 'semua & diganti, bukan yang pertama saja');

  const d = normalise('path/ke/berkas');
  assert.ok(d.stripped.includes('/'), 'karakter tak terukur dilaporkan');
  assert.strictEqual(d.text, 'path ke berkas');

  assert.throws(() => prepare('melakukan update modul'), /update/);
  assert.strictEqual(prepare('Perbaikan modul.').text, 'Perbaikan modul');
  console.log('sanitize self-test OK');
}

module.exports = { prepare, normalise, findForbiddenWords, selfTest };
if (require.main === module) selfTest();
