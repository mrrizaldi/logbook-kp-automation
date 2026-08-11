#!/usr/bin/env node
/**
 * code-snippets.js — potongan kode SUNGGUHAN dari commit, bukan karangan.
 *
 *   node code-snippets.js <sha> [<sha>...]
 *   node code-snippets.js --self-test
 *
 * stdout: JSON [{ repo, sha, path, startLine, code }]   stderr: progress
 *
 * Kenapa ada: prompt laporan dulu menyuruh model "buat kode TypeScript yang
 * REALISTIS", lalu captionnya menuliskan path berkas asli. Hasilnya kode
 * karangan yang tampak diambil dari berkas nyata — misrepresentasi di dokumen
 * yang dinilai pembimbing. Modul ini menyediakan bahan aslinya supaya model
 * tidak punya alasan mengarang.
 *
 * Kode diambil dari PATCH commit, bukan dari isi berkas utuh: patch sudah
 * memuat baris hasil perubahan berikut konteksnya, jadi tidak perlu menebak
 * di mana potongan yang relevan berada.
 */
'use strict';

const path = require('path');
const { spawnSync } = require('child_process');
require('dotenv').config({ path: path.join(__dirname, '.env'), quiet: true });

const GH   = '/usr/bin/gh';
const REPO = (process.env.GITHUB_REPOS || '').split(',')[0].trim();

// Lockfile dan snapshot itu keluaran mesin: besar, tidak dibaca manusia, dan
// tidak menjelaskan apa pun tentang pekerjaan minggu itu.
const SKIP_PATH  = /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$|\.snap$|__snapshots__\//;
const ALLOW_EXT  = /\.tsx?$/;
const MAX_FILE_LINES = 500;
const MIN_HUNK_LINES = 4;
const MAX_HUNK_LINES = 22;

const log = (...a) => process.stderr.write(a.join(' ') + '\n');

function ghApi(endpoint) {
  const res = spawnSync(GH, ['api', endpoint], {
    encoding: 'utf8', timeout: 60000, maxBuffer: 20 * 1024 * 1024,
  });
  if (res.error) throw new Error(`gh tidak bisa dijalankan: ${res.error.message}`);
  if (res.status !== 0) {
    throw new Error(`gh api gagal (exit ${res.status}) untuk ${endpoint}\n`
                    + `stderr: ${(res.stderr || '').trim()}`);
  }
  return JSON.parse(res.stdout);
}

/**
 * Pecah patch unified-diff jadi hunk, dan kembalikan ISI SETELAH perubahan:
 * baris konteks (' ') dan tambahan ('+') dipertahankan, baris hapus ('-')
 * dibuang. Yang keluar adalah kode sebagaimana ia ada pada sha itu.
 *
 * Baris '\ No newline at end of file' bukan isi berkas — dibuang.
 */
function hunksFromPatch(patch) {
  if (!patch) return [];
  const out = [];
  let cur = null;
  for (const line of patch.split('\n')) {
    const head = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (head) {
      if (cur) out.push(cur);
      cur = { startLine: Number(head[1]), lines: [] };
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('\\')) continue;
    if (line.startsWith('-')) continue;
    if (line.startsWith('+') || line.startsWith(' ')) cur.lines.push(line.slice(1));
    else if (line === '') cur.lines.push('');
  }
  if (cur) out.push(cur);
  return out;
}

/** Berapa baris hunk ini yang benar-benar ditambahkan — dipakai untuk memeringkat. */
function addedCount(patch, startLine) {
  const hunks = patch.split(/^(?=@@ )/m).find(h => h.includes(`+${startLine}`)) || '';
  return (hunks.match(/^\+(?!\+\+)/gm) || []).length;
}

function fileLineCount(filename, sha) {
  const enc = `repos/${REPO}/contents/${filename.split('/').map(encodeURIComponent).join('/')}?ref=${sha}`;
  const res = ghApi(enc);
  if (!res.content) return Infinity;
  return Buffer.from(res.content, 'base64').toString('utf8').split('\n').length;
}

function collectSnippets(shas) {
  const out = [];
  const seenPath = new Set();

  for (const sha of shas) {
    const commit = ghApi(`repos/${REPO}/commits/${sha}`);
    for (const f of commit.files || []) {
      if (!ALLOW_EXT.test(f.filename) || SKIP_PATH.test(f.filename)) continue;
      if (!f.patch) { log(`  lewati ${f.filename}: patch tidak tersedia (berkas terlalu besar)`); continue; }
      // Satu potongan per berkas sudah cukup; dua hunk dari berkas yang sama
      // bercerita hal yang sama.
      if (seenPath.has(f.filename)) continue;

      const candidates = hunksFromPatch(f.patch)
        .filter(h => h.lines.length >= MIN_HUNK_LINES)
        .sort((a, b) => addedCount(f.patch, b.startLine) - addedCount(f.patch, a.startLine));
      if (!candidates.length) continue;

      const lines = fileLineCount(f.filename, sha);
      if (lines > MAX_FILE_LINES) { log(`  lewati ${f.filename}: ${lines} baris (> ${MAX_FILE_LINES})`); continue; }

      const h = candidates[0];
      // Dipotong, bukan dibuang: hunk panjang tetap berisi kode asli, dan
      // memotongnya di batas baris tidak mengubah satu karakter pun sisanya.
      const code = h.lines.slice(0, MAX_HUNK_LINES).join('\n').replace(/\s+$/, '');
      seenPath.add(f.filename);
      out.push({ repo: REPO, sha, path: f.filename, startLine: h.startLine, code });
      log(`  ${f.filename} (baris ${h.startLine}, ${code.split('\n').length} baris)`);
    }
  }
  return out;
}

/** Perbandingan yang mengabaikan indentasi dan baris kosong, bukan isi. */
const normalise = s => String(s).replace(/\r/g, '').split('\n')
  .map(l => l.trim()).filter(Boolean).join('\n');

function selfTest() {
  const assert = require('assert');

  const patch = [
    '@@ -1,3 +1,6 @@',
    ' import { sql } from "kysely"',
    '-const a = 1',
    '+const a = 2',
    '+const b = 3',
    ' export {}',
  ].join('\n');
  const h = hunksFromPatch(patch);
  assert.strictEqual(h.length, 1);
  assert.strictEqual(h[0].startLine, 1);
  assert.deepStrictEqual(h[0].lines,
    ['import { sql } from "kysely"', 'const a = 2', 'const b = 3', 'export {}'],
    'baris hapus dibuang, konteks dan tambahan dipertahankan');

  assert.deepStrictEqual(hunksFromPatch(''), []);
  assert.deepStrictEqual(hunksFromPatch(null), []);

  const dua = hunksFromPatch('@@ -1 +1 @@\n+a\n@@ -9,2 +20,2 @@\n+b\n c');
  assert.strictEqual(dua.length, 2);
  assert.strictEqual(dua[1].startLine, 20);

  assert.ok(SKIP_PATH.test('pnpm-lock.yaml'));
  assert.ok(SKIP_PATH.test('apps/web/tests/__snapshots__/a.snap'));
  assert.ok(!SKIP_PATH.test('apps/web/src/database/services/master-data.service.ts'));
  assert.ok(ALLOW_EXT.test('a.ts') && ALLOW_EXT.test('a.tsx'));
  assert.ok(!ALLOW_EXT.test('a.dbml') && !ALLOW_EXT.test('a.json'));

  assert.strictEqual(normalise('  const a = 1\n\n  const b = 2  '), 'const a = 1\nconst b = 2');
  assert.notStrictEqual(normalise('const a = 1'), normalise('const a = 2'));
  console.log('self-test OK');
}

if (require.main === module) {
  if (process.argv.includes('--self-test')) selfTest();
  else {
    try {
      if (!REPO) throw new Error('GITHUB_REPOS kosong di .env');
      const shas = process.argv.slice(2).filter(a => !a.startsWith('--'));
      if (!shas.length) throw new Error('beri minimal satu sha');
      log(`${REPO} · ${shas.length} commit`);
      const snips = collectSnippets(shas);
      log(`${snips.length} potongan asli terkumpul`);
      process.stdout.write(JSON.stringify(snips, null, 2) + '\n');
    } catch (e) { log(`GAGAL: ${e.message}`); process.exit(1); }
  }
}

module.exports = { collectSnippets, hunksFromPatch, normalise, MAX_HUNK_LINES };
