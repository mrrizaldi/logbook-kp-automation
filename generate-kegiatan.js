#!/usr/bin/env node
/**
 * generate-kegiatan.js — daily logbook text from today's GitHub commits.
 *
 *   node generate-kegiatan.js              # hari ini (WIB)
 *   node generate-kegiatan.js 2026-08-10
 *
 * stdout: the kegiatan text, nothing else — pipe it straight into
 *         submit-logbook.js. stderr: progress.
 *
 * Exit 3 = no commits today. That is not an error: it is the signal to ask
 * the human what they did. No template fallback, no invented activity.
 */
'use strict';

const path = require('path');
const { spawnSync } = require('child_process');
require('dotenv').config({ path: path.join(__dirname, '.env'), quiet: true });
const { askJson } = require('./llm');
const { findForbiddenWords, normalise } = require('./sanitize');

const log = (...a) => process.stderr.write(a.join(' ') + '\n');

const todayJakarta = () =>
  new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });

function readCommits(day) {
  const res = spawnSync(process.execPath, [path.join(__dirname, 'github-commits.js'), day],
                        { encoding: 'utf8', timeout: 90000 });
  if (res.status !== 0) {
    throw new Error(`github-commits.js gagal: ${(res.stderr || '').trim().slice(0, 400)}`);
  }
  return JSON.parse(res.stdout);
}

const SYSTEM = [
  'Kamu menulis entri logbook harian Kerja Praktek mahasiswa Teknik Informatika.',
  'Bahasa Indonesia formal dan teknis.',
  'Balas HANYA JSON berbentuk {"kegiatan": "..."} tanpa teks lain.',
].join(' ');

function buildPrompt(commits) {
  return [
    'Tulis satu paragraf kegiatan harian, 3 sampai 4 kalimat, berdasarkan commit berikut:',
    '',
    ...commits.map(c => `- ${c.message}`),
    '',
    'Aturan wajib:',
    '1. DILARANG memakai kata select, insert, update, delete, drop, union dalam bentuk apa pun,',
    '   termasuk di dalam kalimat Indonesia seperti "melakukan update" atau "menghapus (delete)".',
    '   Gunakan: pembaruan, penyesuaian, penambahan, penghapusan, penyempurnaan.',
    '2. Jangan sebut hash commit, nama branch, atau nama file mentah.',
    '3. Jangan pakai karakter "&" — tulis "dan".',
    '4. Jelaskan apa yang dikerjakan dan tujuannya, bukan sekadar menerjemahkan pesan commit.',
    '5. Panjang 3 sampai 4 kalimat, tanpa daftar berpoin.',
    '6. Tulis KALIMAT PENDEK dan lugas. Server penyimpan membuang tanda baca,',
    '   sehingga anak kalimat panjang berkoma akan menyatu dan sulit dibaca.',
    '7. Hanya boleh memakai huruf, angka, spasi, dan tanda hubung. Dilarang',
    '   memakai titik dua, kurung, tanda kutip, garis miring, dan persen.',
    '8. Seluruh jawaban harus sepenuhnya Bahasa Indonesia. Dilarang menyisipkan',
    '   aksara Tionghoa, Jepang, Korea, atau Kiril walau satu karakter.',
    '',
    'Balas JSON: {"kegiatan": "..."}',
  ].join('\n');
}

/** Rejects rather than repairs — a silently-fixed sentence hides a bad prompt. */
function validate(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('Field "kegiatan" kosong');
  const t = text.trim();
  const bad = findForbiddenWords(t);
  if (bad.length) throw new Error(`memuat kata terlarang: ${bad.join(', ')}`);
  if (t.includes('&')) throw new Error('memuat karakter &');
  // MiniMax drops foreign words mid-sentence — seen both "penambahan字段" (CJK)
  // and "yang связывание data" (Cyrillic). Allow-list Latin instead of chasing
  // one script at a time: anything outside Latin/digits/punctuation is a defect.
  const foreign = t.match(/[^\p{Script=Latin}\p{Nd}\p{P}\p{Zs}\n\r+×÷°]/gu);
  if (foreign) {
    throw new Error(`memuat aksara non-Latin: ${[...new Set(foreign)].join('')}`);
  }
  if (t.length < 80)   throw new Error(`terlalu pendek (${t.length} karakter)`);
  if (t.length > 4000) throw new Error(`terlalu panjang (${t.length} karakter)`);
  return t;
}

async function main() {
  const day = process.argv.slice(2).find(a => !a.startsWith('--')) || todayJakarta();
  log(`Hari ${day} WIB`);

  const commits = readCommits(day);
  log(`${commits.length} commit:`);
  commits.forEach(c => log(`  [${c.repo}] ${c.message}`));

  if (!commits.length) {
    log('Tidak ada commit hari ini — teks harus ditulis manusia, bukan dikarang.');
    process.exit(3);
  }

  const prompt = buildPrompt(commits);
  for (let attempt = 1; attempt <= 2; attempt++) {
    const obj = await askJson({
      system: SYSTEM,
      user: attempt === 1 ? prompt
        : prompt + '\n\nPERCOBAAN ULANG: jawaban sebelumnya melanggar salah satu aturan '
                 + '(kata terlarang, karakter &, atau aksara non-Latin). '
                 + 'Periksa lagi setiap kata sebelum menjawab.',
    });
    try {
      const text = validate(obj.kegiatan);
      log(`Kegiatan OK (${text.length} karakter)`);
      process.stdout.write(text + '\n');
      return;
    } catch (e) {
      log(`Percobaan ${attempt} ditolak: ${e.message}`);
      if (attempt === 2) throw new Error(`LLM gagal memenuhi aturan: ${e.message}`);
    }
  }
}

if (process.argv.includes('--self-test')) {
  const assert = require('assert');
  assert.throws(() => validate('Melakukan update pada modul pembayaran '.repeat(3)), /update/);
  assert.throws(() => validate('Perbaikan modul A dan B & C '.repeat(4)), /&/);
  assert.throws(() => validate('Pendek.'), /pendek/);
  assert.throws(() => validate('Melakukan penambahan 字段 pada tabel pembayaran '.repeat(3)),
                /non-Latin/);
  assert.throws(() => validate('Membangun relasi yang связывание data pembayaran '.repeat(3)),
                /non-Latin/);
  assert.ok(validate('Penyesuaian modul pembayaran dilakukan agar setiap transaksi tercatat '
    + 'dengan benar; hasilnya diperiksa ulang (uji manual) sebesar 100% tanpa galat.'),
    'tanda baca, angka, dan persen tetap lolos');
  assert.ok(validate('Melakukan pembaruan pada modul pencatatan pembayaran agar setiap transaksi '
    + 'tercatat pada akun tujuan yang benar. Penyesuaian dilakukan pada lapisan basis data.'));
  assert.deepStrictEqual(findForbiddenWords('drop table'), ['drop']);
  // What the model writes is not what the server stores; show the caller both.
  assert.strictEqual(normalise('Perbaikan modul A, lalu B.').text, 'Perbaikan modul A lalu B');
  console.log('self-test OK');
} else {
  main().catch(e => { log(`GAGAL: ${e.message}`); process.exit(1); });
}
