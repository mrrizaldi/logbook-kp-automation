#!/usr/bin/env node
/**
 * submit-logbook.js — pure HTTP client for PENS KP1 logbook. No browser.
 *
 * Usage:
 *   node submit-logbook.js --dry-run "teks kegiatan"
 *   node submit-logbook.js "teks kegiatan"
 *   echo "teks kegiatan" | node submit-logbook.js --dry-run
 *   MINGGU_OVERRIDE=1 node submit-logbook.js --dry-run "..."
 *   node submit-logbook.js --retry-until=23:59 "teks"
 *   node submit-logbook.js --self-test     (offline, no network)
 *
 * Exit 0 = success, 1 = error, 2 = already submitted today.
 *
 * Retry aman di sini karena cek idempotensi berasal dari SERVER (GET fragmen,
 * cari baris bertanggal hari ini), bukan berkas lokal. Jalan berulang tidak
 * bisa menghasilkan entri dobel: percobaan kedua akan melihat entri percobaan
 * pertama dan berhenti dengan exit 2.
 *
 * Truth lives on the server: week number is read from the page, and the
 * "already submitted" check reads the entry table — no local state file.
 */
'use strict';

const fs   = require('fs');
const path = require('path');
// quiet: dotenv v17 prints a banner on stdout, which would pollute the body dump.
require('dotenv').config({ path: path.join(__dirname, '.env'), quiet: true });
const { prepare } = require('./sanitize');

const ORIGIN    = 'https://online.mis.pens.ac.id';
const SHELL_URL = `${ORIGIN}/mEntry_Logbook_KP1.php`;
const AJAX_URL  = `${ORIGIN}/entry_logbook_kp1.php`;
const CAS_URL   = 'https://login.pens.ac.id/cas/login?service='
                + encodeURIComponent(`${ORIGIN}/index.php?Login=1&halAwal=1`);

// Period identity (nrp, tahun, semester, minggu, kp_daftar, mahasiswa) is NEVER
// taken from .env — those values there are stale from the previous KP period and
// silently point the whole run at the wrong semester. They are scraped from the
// page on every run instead. Only these two are local settings:
const JAM_MULAI  = process.env.JAM_MULAI   || '09:00';
const JAM_SELESAI= process.env.JAM_SELESAI || '17:00';

// Matakuliah is a judgement call, not server truth, so it stays a constant here.
// Deliberately ignores .env MATAKULIAH_ID (still 204693 from last period) and is
// validated against the dropdown the server actually renders.
const MATAKULIAH = '204725'; // TI045101 - Pengembangan Perangkat Lunak berbasis Agile

const MONTHS = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

const log = (...a) => process.stderr.write(a.join(' ') + '\n');

// ── Retry ─────────────────────────────────────────────────────────────────────
// Interval dan batas bisa ditimpa lewat env HANYA untuk pengujian; unit systemd
// tidak pernah menyetelnya.
const RETRY_INTERVAL_MS = Number(process.env.RETRY_INTERVAL_MS || 5 * 60 * 1000);
// Pengaman kalau jam sistem aneh (NTP melompat, zona berubah): batas waktu saja
// tidak cukup untuk menghentikan loop kalau jamnya sendiri yang tidak maju.
const RETRY_MAX_ATTEMPTS = Number(process.env.RETRY_MAX_ATTEMPTS || 60);

/**
 * Kegagalan yang TIDAK akan berubah kalau diulang. Menunggu lima jam untuk
 * salah satu dari ini sia-sia, dan menyembunyikan penyebabnya di balik puluhan
 * percobaan yang semuanya gagal dengan alasan sama.
 */
const DETERMINISTIC = [
  /tidak ada di dropdown/i,          // matakuliah 204725 tidak ada di periode ini
  /Fragmen membalas minggu/i,        // valMinggu tidak cocok
  /kp_daftar\/mahasiswa tidak ada/i, // identitas form tidak ketemu
  /Teks kegiatan kosong/i,
  /kata terlarang/i,                 // teks kena filter server
  /SUMOPOD_API_KEY/i,
  /gh api gagal|gh tidak bisa dijalankan/i,
  /Missing required env var/i,
];

/**
 * Selain daftar di atas, semuanya dianggap transient. Defaultnya sengaja
 * "ulangi": modul ini dibuat justru untuk anomali MIS yang tidak bernama, dan
 * pemborosan terburuknya sudah dibatasi tenggat serta RETRY_MAX_ATTEMPTS.
 */
function classify(err) {
  const msg = String(err && err.message || err);
  return DETERMINISTIC.some(re => re.test(msg)) ? 'deterministik' : 'transient';
}

/** Jam dinding WIB — dipisah supaya bisa dipalsukan di self-test. */
function wibNow(d = new Date()) {
  return {
    date: d.toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' }),
    time: d.toLocaleTimeString('en-GB', { timeZone: 'Asia/Jakarta', hour12: false }).slice(0, 5),
  };
}

function parseRetryUntil(args) {
  const flag = args.find(a => a.startsWith('--retry-until='));
  if (!flag) return null;
  const v = flag.slice('--retry-until='.length).trim();
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) {
    throw new Error(`--retry-until harus HH:MM 24 jam, dapat "${v}"`);
  }
  return v;
}

/**
 * Perbandingan string cukup karena HH:MM selalu dua digit. Yang tidak bisa
 * ditangani perbandingan string adalah pergantian hari — pukul 00:10 terbaca
 * lebih kecil daripada batas 23:59 dan loop tidak akan pernah berhenti. Karena
 * itu tanggal WIB awal ikut dibandingkan.
 */
function lewatBatas(mulai, sekarang, retryUntil) {
  return sekarang.date !== mulai.date || sekarang.time >= retryUntil;
}

/**
 * @param {object} o
 * @param {(n:number)=>Promise<'success'|'already'|'dry'>} o.attempt mulai dari login CAS
 * @returns {Promise<{outcome:string, attempts:number, error?:Error}>}
 */
async function runWithRetry(o) {
  const {
    attempt, retryUntil,
    intervalMs  = RETRY_INTERVAL_MS,
    maxAttempts = RETRY_MAX_ATTEMPTS,
    now = wibNow,
    sleep = ms => new Promise(r => setTimeout(r, ms)),
    onFirstFailure = async () => {},
    onGiveUp = async () => {},
    onDeterministic = async () => {},
  } = o;

  const mulai = now();
  let n = 0;
  for (;;) {
    n++;
    try {
      return { outcome: await attempt(n), attempts: n };
    } catch (e) {
      const jenis = classify(e);
      log(`percobaan ${n} @ ${now().time} WIB gagal (${jenis}): ${e.message}`);

      if (jenis === 'deterministik') {
        await onDeterministic(e, n);
        return { outcome: 'deterministik', attempts: n, error: e };
      }
      // Tanpa --retry-until perilakunya persis seperti sebelum ada retry.
      if (!retryUntil) throw e;
      if (n >= maxAttempts) {
        await onGiveUp(e, n, `batas ${maxAttempts} percobaan`);
        return { outcome: 'menyerah', attempts: n, error: e };
      }
      if (lewatBatas(mulai, now(), retryUntil)) {
        await onGiveUp(e, n, `batas waktu ${retryUntil}`);
        return { outcome: 'menyerah', attempts: n, error: e };
      }
      // Satu pesan di percobaan pertama, lalu diam. Enam puluh notifikasi
      // untuk satu situs yang sedang ngadat bukan informasi, itu kebisingan.
      if (n === 1) await onFirstFailure(e, retryUntil);
      await sleep(intervalMs);
      // Diperiksa lagi setelah tidur: tidur lima menit bisa melewati tenggat.
      if (lewatBatas(mulai, now(), retryUntil)) {
        await onGiveUp(e, n, `batas waktu ${retryUntil}`);
        return { outcome: 'menyerah', attempts: n, error: e };
      }
    }
  }
}

// ── Cookie jar ────────────────────────────────────────────────────────────────
// One flat Map. The two hosts (CAS + MIS) never share a cookie name here, and
// ponytail: a scoped jar buys nothing until they do.
const jar = new Map();

function storeCookies(res) {
  const raw = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);
  for (const line of raw) {
    const [pair] = line.split(';');
    const i = pair.indexOf('=');
    if (i > 0) jar.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
  }
}

const cookieHeader = () =>
  [...jar].map(([k, v]) => `${k}=${v}`).join('; ');

/**
 * fetch that follows redirects manually so Set-Cookie on EVERY hop is kept.
 * redirect:'follow' would drop the intermediate CAS cookies.
 */
async function req(url, { method = 'GET', body = null, referer = null } = {}) {
  let current = url;
  for (let hop = 0; hop < 10; hop++) {
    const headers = { 'User-Agent': UA, 'Accept': '*/*' };
    if (jar.size) headers['Cookie'] = cookieHeader();
    if (referer)  headers['Referer'] = referer;
    if (body !== null) headers['Content-Type'] = 'application/x-www-form-urlencoded';

    const res = await fetch(current, {
      method: hop === 0 ? method : 'GET',
      headers,
      body: hop === 0 ? body : undefined,
      redirect: 'manual',
    });
    storeCookies(res);

    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      current = new URL(res.headers.get('location'), current).toString();
      log(`  ${res.status} → ${current}`);
      continue;
    }
    const text = await res.text();
    log(`  ${res.status} ${current} (${text.length} bytes)`);
    // 5xx dijadikan error di sini, bukan dibiarkan lolos jadi "parsing gagal"
    // di hilir — klasifikasi transient jadi jujur, bukan menebak dari gejala.
    if (res.status >= 500) {
      throw new Error(`HTTP ${res.status} dari ${current}`);
    }
    return { status: res.status, url: current, text };
  }
  throw new Error('Terlalu banyak redirect');
}

// ── Parsing ───────────────────────────────────────────────────────────────────
const decode = s => s
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&nbsp;/g, ' ');

/** Hidden fields of the CAS form (lt / execution / _eventId — whichever exists). */
function casHiddenFields(html) {
  const form = html.match(/<form[^>]*id="fm1"[\s\S]*?<\/form>/i);
  const scope = form ? form[0] : html;
  const out = {};
  for (const m of scope.matchAll(/<input[^>]*type="hidden"[^>]*>/gi)) {
    const name  = m[0].match(/name="([^"]*)"/i);
    const value = m[0].match(/value="([^"]*)"/i);
    if (name) out[name[1]] = value ? decode(value[1]) : '';
  }
  const action = scope.match(/<form[^>]*id="fm1"[^>]*action="([^"]*)"/i);
  return { fields: out, action: action ? decode(action[1]) : null };
}

/**
 * Current week, straight from the shell page:
 *   <body onload="showEntry_Logbook_KP1(2026, 1, 2)">
 * Note the spaces after the commas — \d+,\d+,\d+ would return null here.
 * No date arithmetic fallback: if this fails we stop.
 */
function parseMinggu(html) {
  const m = html.match(/showEntry_Logbook_KP1\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/);
  if (!m) return null;
  return { tahun: m[1], semester: m[2], minggu: Number(m[3]) };
}

/**
 * Everything the POST needs, read off the fragment the server just rendered:
 *   onClick="simpan_data_logbook1(3123600001,2026,1,2)"  → nrp/tahun/semester/minggu
 *   <input type="hidden" name="kp_daftar" value="7853">  → kp_daftar, mahasiswa
 * Scraped rather than configured, because every one of these changes each period.
 */
function parseFormIdentity(html) {
  const call = html.match(
    /simpan_data_logbook1\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/);
  if (!call) return null;
  const hidden = name => {
    const m = html.match(new RegExp(`<input[^>]*name="${name}"[^>]*value="([^"]*)"`, 'i'));
    return m ? m[1] : null;
  };
  return {
    nrp: call[1], tahun: call[2], semester: call[3], minggu: Number(call[4]),
    kpDaftar: hidden('kp_daftar'), mahasiswa: hidden('mahasiswa'),
  };
}

/** True when the dropdown the server rendered actually offers this matakuliah. */
const hasMatakuliahOption = (html, value) =>
  new RegExp(`<option[^>]*value="${value}"`, 'i').test(html);

/**
 * Entry rows of the fragment. Matches on shape, not position, so the stray
 * <script>alert('Hapus Data Gagal')</script> the server prepends to EVERY
 * fragment cannot shift any index.
 */
function parseEntries(html) {
  const rows = [];
  for (const tr of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...tr[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)]
      .map(c => decode(c[1].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim());
    if (cells.length >= 6 && /^\d{2}-[A-Z]{3}-\d{2}$/.test(cells[1])) {
      rows.push({ no: cells[0], tanggal: cells[1], jamMulai: cells[2],
                  jamSelesai: cells[3], kegiatan: cells[4], matakuliah: cells[5] });
    }
  }
  return rows;
}

// ── Dates (Asia/Jakarta, hardcoded month names — never toLocaleDateString) ────
function todayJakarta() {
  const iso = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' }); // YYYY-MM-DD
  const [y, m, d] = iso.split('-');
  return { iso, table: `${d}-${MONTHS[Number(m) - 1]}-${y.slice(2)}` };
}

// ── Sanitising ────────────────────────────────────────────────────────────────
// Both layers live in sanitize.js, shared with generate-kegiatan.js so the
// generator and the sender cannot drift apart on what the server accepts.

// ── Body (order matters — mirrors simpan_data_logbook1 in absen.js) ───────────
function buildBody(id, { tanggal, kegiatan, sid }) {
  const p = new URLSearchParams();
  p.append('valnrpMahasiswa', id.nrp);
  p.append('valTahun',        id.tahun);
  p.append('valSemester',     id.semester);
  p.append('Simpan',          '1');
  p.append('valMinggu',       String(id.minggu));
  p.append('tanggal',         tanggal);
  p.append('jam_mulai',       JAM_MULAI);
  p.append('jam_selesai',     JAM_SELESAI);
  p.append('kegiatan',        kegiatan);
  p.append('sesuai_kuliah',   '1');
  p.append('matakuliah',      MATAKULIAH);
  p.append('kp_daftar',       id.kpDaftar);
  p.append('mahasiswa',       id.mahasiswa);
  p.append('Setuju',          '1');
  p.append('sid',             String(sid));
  return p.toString();
}

// nrp is unknown on the first fetch (the shell page's onload call omits it) and
// the server does not need it — showEntry_Logbook_KP1 leaves it out too.
const fragmentUrl = (s, minggu, sid) =>
  AJAX_URL + '?'
  + (s.nrp ? `valnrpMahasiswa=${s.nrp}&` : '')
  + `valTahun=${s.tahun}&valSemester=${s.semester}&valMinggu=${minggu}&sid=${sid}`;

function dump(name, text) {
  const p = `/tmp/logbook-${name}-${Date.now()}.html`;
  fs.writeFileSync(p, text);
  return p;
}

// ── Notifikasi ────────────────────────────────────────────────────────────────
// Its own bot (TELEGRAM_LOGBOOK_TOKEN), separate from the monitoring bot that
// openclaw-monitor long-polls: sendMessage never conflicts, but getUpdates for
// the planned ask-the-human flow would 409 against it.
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function notify(text) {
  const token = process.env.TELEGRAM_LOGBOOK_TOKEN;
  if (!token) { log('  (TELEGRAM_LOGBOOK_TOKEN kosong — notifikasi dilewati)'); return; }
  try {
    const { sendMessage } = require('./telegram');
    const r = await sendMessage(text, token);
    log(`  notifikasi terkirim (HTTP ${r.status})`);
  } catch (e) {
    // A failed notification is not a failed submit.
    log(`  notifikasi gagal, diabaikan: ${e.message}`);
  }
}

const msgSukses = ({ tanggal, minggu, jamMulai, jamSelesai, nokplogbook, tersimpan, percobaan }) =>
  [`\u2705 <b>Logbook tersimpan</b>`,
   ...(percobaan > 1
     ? [`\u{1F501} Berhasil di percobaan ke-${percobaan}, pukul `
        + `${new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Jakarta', hour12: false }).slice(0, 5)} WIB`]
     : []),
   `\u{1F4C5} ${esc(tanggal)} \u00b7 minggu ke-${minggu} \u00b7 ${esc(jamMulai)}-${esc(jamSelesai)}`,
   `\u{1F517} nokplogbook: <code>${esc(nokplogbook || '?')}</code>`,
   ``,
   `<b>Teks yang TERSIMPAN di server</b> (tanda baca dibuang server):`,
   esc(tersimpan)].join('\n');

const msgSudahAda = ({ tanggal, minggu, tersimpan }) =>
  [`\u2139\ufe0f <b>Logbook hari ini sudah ada</b>`,
   `\u{1F4C5} ${esc(tanggal)} \u00b7 minggu ke-${minggu}`,
   `Tidak melakukan apa-apa.`,
   ``,
   `<b>Entri yang sudah tersimpan:</b>`,
   esc(tersimpan)].join('\n');

const msgAkanUlang = ({ langkah, error, retryUntil }) =>
  [`\u26a0\ufe0f <b>Logbook gagal, akan diulang</b>`,
   `\u{1F4CD} Langkah: ${esc(langkah)}`,
   `\u{1F6A8} ${esc(String(error).slice(0, 300))}`,
   ``,
   `Mencoba lagi tiap 5 menit sampai ${esc(retryUntil)} WIB.`,
   `Tidak ada notifikasi lagi sampai berhasil atau menyerah.`].join('\n');

const msgMenyerah = ({ percobaan, alasan, error }) =>
  [`\u274c <b>Logbook menyerah</b>`,
   `\u{1F501} ${percobaan} percobaan, berhenti karena ${esc(alasan)}`,
   `\u{1F6A8} Error terakhir: ${esc(String(error).slice(0, 400))}`,
   `\u{1F552} ${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}`].join('\n');

const msgGagal = ({ langkah, error, deterministik }) =>
  [`\u274c <b>Logbook GAGAL</b>`,
   `\u{1F4CD} Langkah: ${esc(langkah)}`,
   `\u{1F6A8} ${esc(String(error).slice(0, 500))}`,
   ...(deterministik
     ? [``, `Tidak diulang: kegagalan ini tidak akan berubah kalau dicoba lagi.`]
     : []),
   `\u{1F552} ${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}`].join('\n');

// ── Main ──────────────────────────────────────────────────────────────────────
async function readKegiatan(args) {
  const inline = args.filter(a => !a.startsWith('--')).join(' ').trim();
  if (inline) return inline;
  if (process.stdin.isTTY) return '';
  let buf = '';
  for await (const chunk of process.stdin) buf += chunk;
  return buf.trim();
}

let langkah = 'persiapan';

/**
 * Teks disiapkan SEKALI, di luar loop. Kalau digenerate ulang tiap percobaan,
 * token terbakar percuma dan tiap percobaan mengirim kalimat yang berbeda —
 * entri yang akhirnya masuk jadi bukan yang sudah diperiksa.
 */
async function prepareKegiatan(args) {
  const raw = await readKegiatan(args);
  if (!raw) throw new Error('Teks kegiatan kosong. Beri lewat argumen CLI atau stdin.');
  const clean = prepare(raw);              // throws on forbidden words
  if (clean.mapped.length)   log(`  dipetakan ke padanan aman: ${clean.mapped.join(' ')}`);
  if (clean.stripped.length) log(`  karakter belum teruji, diganti spasi: ${clean.stripped.join(' ')}`);
  log(`Kegiatan OK (${clean.text.length} karakter)`);
  return clean.text;
}

/**
 * Satu percobaan penuh, SELALU dari login CAS. Sesi yang basi atau setengah
 * jadi termasuk penyebab gagal yang masuk akal, jadi mengulang dari tengah
 * hanya akan mengulangi kegagalan yang sama.
 */
async function attemptSubmit({ kegiatan, dryRun, percobaan = 1 }) {
  jar.clear();

  langkah = 'login CAS';
  log('1/5 CAS login');
  const casPage = await req(CAS_URL);
  const { fields, action } = casHiddenFields(casPage.text);
  if (!action) throw new Error('Form CAS #fm1 tidak ketemu — halaman login berubah?');
  log(`  hidden CAS: ${Object.keys(fields).join(', ') || '(none)'}`);

  const loginBody = new URLSearchParams({
    ...fields,
    username: process.env.PENS_USERNAME,
    password: process.env.PENS_PASSWORD,
    submit: 'LOGIN',
  }).toString();

  const landed = await req(new URL(action, 'https://login.pens.ac.id').toString(),
                           { method: 'POST', body: loginBody, referer: CAS_URL });
  if (!landed.url.includes('Login=1')) {
    throw new Error(`Login CAS gagal — mendarat di ${landed.url} (dump: ${dump('cas', landed.text)})`);
  }
  log(`  login OK → ${landed.url}`);

  langkah = 'ambil minggu';
  log('2/5 Ambil nomor minggu dari server');
  const shell = await req(SHELL_URL, { referer: `${ORIGIN}/index.php` });
  const parsed = parseMinggu(shell.text);
  if (!parsed) {
    throw new Error(`Gagal membaca onload showEntry_Logbook_KP1(...) (dump: ${dump('shell', shell.text)})`);
  }
  const minggu = process.env.MINGGU_OVERRIDE
    ? Number(process.env.MINGGU_OVERRIDE)
    : parsed.minggu;
  log(`  server: tahun=${parsed.tahun} semester=${parsed.semester} minggu=${parsed.minggu}`
      + (process.env.MINGGU_OVERRIDE ? `  → override ke ${minggu}` : ''));

  langkah = 'ambil fragmen';
  log('3/5 Ambil fragmen minggu berjalan');
  const today = todayJakarta();
  const frag = await req(fragmentUrl(parsed, minggu, Math.random()), { referer: SHELL_URL });

  const id = parseFormIdentity(frag.text);
  if (!id) {
    throw new Error(`Gagal membaca simpan_data_logbook1(...) dari fragmen (dump: ${dump('frag', frag.text)})`);
  }
  if (!id.kpDaftar || !id.mahasiswa) {
    throw new Error(`kp_daftar/mahasiswa tidak ada di fragmen (dump: ${dump('frag', frag.text)})`);
  }
  if (id.minggu !== minggu) {
    throw new Error(`Fragmen membalas minggu ${id.minggu}, diminta ${minggu}`);
  }
  if (!hasMatakuliahOption(frag.text, MATAKULIAH)) {
    throw new Error(`Matakuliah ${MATAKULIAH} tidak ada di dropdown periode ini`);
  }
  log(`  identitas dari server: nrp=${id.nrp} tahun=${id.tahun} semester=${id.semester} `
      + `minggu=${id.minggu} kp_daftar=${id.kpDaftar} mahasiswa=${id.mahasiswa}`);

  const entries = parseEntries(frag.text);
  log(`  ${entries.length} entri di minggu ${minggu}: `
      + (entries.map(e => e.tanggal).join(', ') || '(kosong)'));
  const sudah = entries.find(e => e.tanggal === today.table);
  if (sudah) {
    log(`  sudah ada entri ${today.table} — tidak submit`);
    await notify(msgSudahAda({ tanggal: today.table, minggu, tersimpan: sudah.kegiatan }));
    process.stdout.write('already submitted');
    return 'already';
  }

  log('4/5 Rakit body');
  const body = buildBody(id, { tanggal: today.iso, kegiatan, sid: Math.random() });

  if (dryRun) {
    log('DRY RUN — tidak ada POST yang dikirim');
    process.stdout.write(body + '\n');
    return 'dry';
  }

  langkah = 'POST simpan';
  log(`5/5 POST ${AJAX_URL}`);
  const posted = await req(AJAX_URL, { method: 'POST', body, referer: SHELL_URL });
  log(`  respons POST diabaikan sesuai rancangan (dump: ${dump('post', posted.text)})`);

  langkah = 'verifikasi';
  log('Verifikasi: GET ulang fragmen');
  const after = await req(fragmentUrl(id, minggu, Math.random()), { referer: SHELL_URL });
  const row = parseEntries(after.text).find(e => e.tanggal === today.table);
  if (!row) {
    throw new Error(`Entri ${today.table} tidak muncul setelah POST (dump: ${dump('verify', after.text)})`);
  }
  log(`  OK: ${JSON.stringify(row)}`);
  const nok = (after.text.match(
    new RegExp(`nokplogbook=(\\d+)[^>]*>[\\s\\S]{0,400}?${today.table}`)) || [])[1]
    || (after.text.match(/nokplogbook=(\d+)/g) || []).pop()?.split('=')[1];
  process.stdout.write(`success: minggu ${minggu}`);

  await notify(msgSukses({
    tanggal: today.table, minggu, jamMulai: row.jamMulai, jamSelesai: row.jamSelesai,
    nokplogbook: nok, tersimpan: row.kegiatan, percobaan,
  }));
  return 'success';
}

// ── Main ──────────────────────────────────────────────────────────────────────
const EXIT = { success: 0, dry: 0, already: 2, deterministik: 1, menyerah: 1 };

async function main() {
  const args       = process.argv.slice(2);
  const dryRun     = args.includes('--dry-run');
  const retryUntil = parseRetryUntil(args);
  const kegiatan   = await prepareKegiatan(args);

  if (retryUntil) log(`Retry aktif: ulangi tiap ${RETRY_INTERVAL_MS / 1000}s sampai ${retryUntil} WIB `
                      + `(maks ${RETRY_MAX_ATTEMPTS} percobaan)`);

  const res = await runWithRetry({
    retryUntil,
    attempt: percobaan => attemptSubmit({ kegiatan, dryRun, percobaan }),
    onFirstFailure: (e) => notify(msgAkanUlang({ langkah, error: e.message, retryUntil })),
    onDeterministic: (e) => notify(msgGagal({ langkah, error: e.message, deterministik: true })),
    onGiveUp: (e, n, alasan) => notify(msgMenyerah({ percobaan: n, alasan, error: e.message })),
  });

  if (res.outcome === 'deterministik' || res.outcome === 'menyerah') {
    process.stdout.write(`error: ${res.error.message}`);
  }
  log(`selesai: ${res.outcome} setelah ${res.attempts} percobaan`);
  process.exitCode = EXIT[res.outcome] ?? 1;
}

// ── Offline self-check for the parsing/sanitising logic ──────────────────────
async function selfTest() {
  const assert = require('assert');

  assert.deepStrictEqual(
    parseMinggu('<body onload="showEntry_Logbook_KP1(2026, 1, 2)">'),
    { tahun: '2026', semester: '1', minggu: 2 }, 'spasi setelah koma');
  assert.deepStrictEqual(
    parseMinggu('showEntry_Logbook_KP1(2026,1,12)'),
    { tahun: '2026', semester: '1', minggu: 12 }, 'tanpa spasi');
  assert.strictEqual(parseMinggu('<body onload="lainnya()">'), null, 'gagal = null');

  const frag = `﻿<script>alert('Hapus Data Gagal')</script>
    <tr style="font-weight:bold"><td>No</td><td>Tanggal</td><td>Jam Mulai</td>
      <td>Jam Selesai</td><td>Kegiatan</td><td>Matakuliah</td></tr>
    <tr><td align="center">1</td><td align="center">04-AUG-26</td>
      <td align="center">09:00</td><td align="center">17:00</td>
      <td>kerja &amp; lapor</td><td>Pengembangan Perangkat Lunak berbasis Agile</td>
      <td><a href="x.php?nokplogbook=591969"></a></td><td></td><td></td><td>&nbsp;</td></tr>`;
  const rows = parseEntries(frag);
  assert.strictEqual(rows.length, 1, 'header row tidak ikut, alert tidak menggeser indeks');
  assert.strictEqual(rows[0].tanggal, '04-AUG-26');
  assert.strictEqual(rows[0].kegiatan, 'kerja & lapor');

  // ── Retry: klasifikasi ─────────────────────────────────────────────────────
  const det = [
    'Matakuliah 204725 tidak ada di dropdown periode ini',
    'Fragmen membalas minggu 3, diminta 2',
    'kp_daftar/mahasiswa tidak ada di fragmen (dump: x)',
    'Teks kegiatan kosong. Beri lewat argumen CLI atau stdin.',
    'memuat kata terlarang: update',
    'SUMOPOD_API_KEY tidak ada di environment',
    'gh api gagal (exit 1) untuk repos/x',
    'Missing required env var: PENS_PASSWORD',
  ];
  for (const m of det) assert.strictEqual(classify(new Error(m)), 'deterministik', m);

  const trans = [
    'fetch failed',
    'connect ECONNREFUSED 202.9.85.72:443',
    'read ECONNRESET',
    'HTTP 503 dari https://online.mis.pens.ac.id/mEntry_Logbook_KP1.php',
    'Login CAS gagal — mendarat di https://login.pens.ac.id/cas/login',
    'Gagal membaca onload showEntry_Logbook_KP1(...)',
    'Entri 11-AUG-26 tidak muncul setelah POST',
    'The operation was aborted due to timeout',
    'galat yang belum pernah terlihat',   // default = transient, sengaja
  ];
  for (const m of trans) assert.strictEqual(classify(new Error(m)), 'transient', m);

  // ── Retry: parsing flag dan batas waktu ────────────────────────────────────
  assert.strictEqual(parseRetryUntil(['--retry-until=23:59']), '23:59');
  assert.strictEqual(parseRetryUntil(['--dry-run']), null, 'default mati');
  assert.throws(() => parseRetryUntil(['--retry-until=24:00']), /HH:MM/);
  assert.throws(() => parseRetryUntil(['--retry-until=7:5']), /HH:MM/);

  const h = { date: '2026-08-11', time: '19:00' };
  assert.ok(!lewatBatas(h, { date: '2026-08-11', time: '23:58' }, '23:59'));
  assert.ok(lewatBatas(h, { date: '2026-08-11', time: '23:59' }, '23:59'), 'tepat batas = berhenti');
  assert.ok(lewatBatas(h, { date: '2026-08-12', time: '00:10' }, '23:59'),
            'ganti hari berhenti walau jam terbaca lebih kecil');

  // ── Retry: loop, dengan jam dan tidur palsu ────────────────────────────────
  // Jam palsu WAJIB ikut mengganti tanggal saat lewat tengah malam. Versi
  // pertama tidak, dan test batas-waktu lolos ke batas 60 percobaan karena
  // satu-satunya penjaga rollover memang perbandingan TANGGAL — jam palsunya
  // yang berbohong, bukan kodenya.
  const jamPalsu = (mulai, langkahMenit) => {
    let menit = Number(mulai.slice(0, 2)) * 60 + Number(mulai.slice(3));
    const fmt = () => ({
      date: ['2026-08-11', '2026-08-12', '2026-08-13'][Math.floor(menit / 1440)],
      time: String(Math.floor(menit % 1440 / 60)).padStart(2, '0')
          + ':' + String(menit % 60).padStart(2, '0'),
    });
    return { now: fmt, maju: () => { menit += langkahMenit; } };
  };

  {
    const j = jamPalsu('23:50', 15);
    assert.deepStrictEqual(j.now(), { date: '2026-08-11', time: '23:50' });
    j.maju();
    assert.deepStrictEqual(j.now(), { date: '2026-08-12', time: '00:05' },
                           'jam palsu ikut mengganti tanggal');
  }

  // (a) sukses di percobaan ke-3
  {
    const jam = jamPalsu('19:00', 5);
    let n = 0, pesanPertama = 0;
    const r = await runWithRetry({
      retryUntil: '23:59', intervalMs: 0, now: jam.now,
      sleep: async () => jam.maju(),
      onFirstFailure: async () => { pesanPertama++; },
      attempt: async () => { n++; if (n < 3) throw new Error('fetch failed'); return 'success'; },
    });
    assert.deepStrictEqual({ outcome: r.outcome, attempts: r.attempts },
                           { outcome: 'success', attempts: 3 });
    assert.strictEqual(pesanPertama, 1, 'hanya satu notifikasi walau dua kali gagal');
  }

  // (b) entri sudah ada = berhenti, bukan diulang
  {
    const r = await runWithRetry({ retryUntil: '23:59', intervalMs: 0,
      attempt: async () => 'already' });
    assert.deepStrictEqual({ outcome: r.outcome, attempts: r.attempts },
                           { outcome: 'already', attempts: 1 });
  }

  // (c) batas waktu terlewat
  {
    const jam = jamPalsu('23:40', 10);
    let menyerah = null;
    const r = await runWithRetry({
      retryUntil: '23:59', intervalMs: 0, now: jam.now,
      sleep: async () => jam.maju(),
      onGiveUp: async (e, n, alasan) => { menyerah = { n, alasan }; },
      attempt: async () => { throw new Error('fetch failed'); },
    });
    assert.strictEqual(r.outcome, 'menyerah');
    assert.match(menyerah.alasan, /batas waktu 23:59/);
    assert.ok(r.attempts >= 1 && r.attempts <= 3, `berhenti cepat, bukan ${r.attempts}x`);
  }

  // (d) kegagalan deterministik berhenti di percobaan pertama
  {
    let ulang = 0, det2 = 0;
    const r = await runWithRetry({
      retryUntil: '23:59', intervalMs: 0,
      sleep: async () => { ulang++; },
      onDeterministic: async () => { det2++; },
      attempt: async () => { throw new Error('Matakuliah 204725 tidak ada di dropdown'); },
    });
    assert.deepStrictEqual({ outcome: r.outcome, attempts: r.attempts },
                           { outcome: 'deterministik', attempts: 1 });
    assert.strictEqual(ulang, 0, 'tidak pernah tidur');
    assert.strictEqual(det2, 1);
  }

  // (e) batas percobaan keras, kalau jam macet
  {
    const r = await runWithRetry({
      retryUntil: '23:59', intervalMs: 0, maxAttempts: 4,
      now: () => ({ date: '2026-08-11', time: '19:00' }),   // jam tidak pernah maju
      sleep: async () => {},
      attempt: async () => { throw new Error('fetch failed'); },
    });
    assert.deepStrictEqual({ outcome: r.outcome, attempts: r.attempts },
                           { outcome: 'menyerah', attempts: 4 });
  }

  // (f) tanpa --retry-until, kegagalan dilempar seperti sebelum ada retry
  {
    await assert.rejects(() => runWithRetry({
      retryUntil: null, attempt: async () => { throw new Error('fetch failed'); },
    }), /fetch failed/);
  }

  require('./sanitize').selfTest();
  assert.throws(() => prepare('melakukan update modul'), /update/i);
  assert.strictEqual(prepare('Satu hal, dua. Tiga.').text, 'Satu hal dua - Tiga');

  const idFrag = `<input type="hidden" name="kp_daftar" id="kp_daftar" value="7853" />
    <input type="hidden" name="mahasiswa" id="mahasiswa" value="23516" />
    <option value="204725" >TI045101</option>
    <input type="button" name="Button" value="Simpan" onClick="simpan_data_logbook1(3123600001,2026,1,2)">`;
  const id = parseFormIdentity(idFrag);
  assert.deepStrictEqual(id, { nrp: '3123600001', tahun: '2026', semester: '1',
    minggu: 2, kpDaftar: '7853', mahasiswa: '23516' }, 'identitas dari fragmen');
  assert.ok(hasMatakuliahOption(idFrag, '204725'));
  assert.ok(!hasMatakuliahOption(idFrag, '204693'), 'matakuliah asing ditolak');
  assert.strictEqual(parseFormIdentity('<div>tanpa tombol</div>'), null);

  const body = buildBody(id, { tanggal: '2026-08-10', kegiatan: 'a b', sid: 0.5 });
  assert.deepStrictEqual(
    [...new URLSearchParams(body).keys()],
    ['valnrpMahasiswa','valTahun','valSemester','Simpan','valMinggu','tanggal',
     'jam_mulai','jam_selesai','kegiatan','sesuai_kuliah','matakuliah','kp_daftar',
     'mahasiswa','Setuju','sid'], 'urutan parameter');
  assert.ok(body.includes('kegiatan=a+b'), 'kegiatan ter-encode');

  const t = todayJakarta();
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(t.iso) && /^\d{2}-[A-Z]{3}-\d{2}$/.test(t.table), t.table);

  console.log('self-test OK');
}

// Exported so the three notification shapes can be exercised without a POST.
module.exports = {
  msgSukses, msgSudahAda, msgGagal, msgAkanUlang, msgMenyerah, notify,
  classify, parseRetryUntil, lewatBatas, wibNow, runWithRetry,
};

if (require.main !== module) {
  // required as a module: expose helpers only, run nothing
} else if (process.argv.includes('--self-test')) {
  selfTest().catch(e => { console.error(e); process.exit(1); });
} else {
  main().catch(async e => {
    // Jalur ini dipakai saat retry MATI, dan saat persiapan teks gagal sebelum
    // loop dimulai. Kegagalan di dalam loop sudah punya notifikasinya sendiri.
    log(`GAGAL di ${langkah}: ${e.message}`);
    process.stdout.write(`error: ${e.message}`);
    await notify(msgGagal({ langkah, error: e.message,
                            deterministik: classify(e) === 'deterministik' }));
    process.exit(1);
  });
}
