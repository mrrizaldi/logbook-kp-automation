/**
 * config.js — Centralized configuration, reads from .env in project root
 * Copy .env.example → .env and fill in your values before running.
 */
const path = require('path');
// quiet: the dotenv v17 banner goes to stdout and corrupts anything that parses it.
require('dotenv').config({ path: path.join(__dirname, '.env'), quiet: true });

function required(key) {
  const val = process.env[key];
  if (!val) throw new Error(`Missing required env var: ${key}. See .env.example`);
  return val;
}

function findChromium() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  const { execSync } = require('child_process');
  try {
    const found = execSync(
      `find ${process.env.HOME}/.cache/ms-playwright -name "chrome-headless-shell" -type f 2>/dev/null | head -1`,
      { encoding: 'utf8' }
    ).trim();
    if (found) return found;
  } catch {}
  return '/usr/bin/chromium-browser';
}

module.exports = {
  // PENS credentials
  PENS_USERNAME: required('PENS_USERNAME'),
  PENS_PASSWORD: required('PENS_PASSWORD'),

  // Student identity (for laporan cover)
  STUDENT: {
    nama : required('STUDENT_NAMA'),
    nrp  : required('STUDENT_NRP'),
    kelas: process.env.STUDENT_KELAS  || '3 D4 IT A',
    pt   : required('STUDENT_PT'),
    dosen: required('STUDENT_DOSEN'),
  },

  // KP schedule — KP_START harus Senin pertama periode BERJALAN.
  KP_START     : new Date(`${required('KP_START')}T00:00:00+07:00`),
  // TAHUN, KP_SEMESTER, dan MATAKULIAH_ID sudah dibuang: submit-logbook.js
  // meng-scrape ketiganya dari halaman, dan pola `process.env.X || default`
  // membuat nilai periode lalu diam-diam menang. Jangan dikembalikan.

  // Commit sekarang dari GitHub lewat github-commits.js, yang otentikasinya
  // ikut gh CLI (~/.config/gh/hosts.yml). Tidak ada token repo di sini.
  GITHUB_REPOS : process.env.GITHUB_REPOS  || '',
  GITHUB_AUTHOR: process.env.GITHUB_AUTHOR || '',

  // Telegram bot
  TELEGRAM_TOKEN  : required('TELEGRAM_TOKEN'),
  // Separate bot for the logbook, so monitoring's long-polling stays untouched.
  TELEGRAM_LOGBOOK_TOKEN: process.env.TELEGRAM_LOGBOOK_TOKEN || '',
  TELEGRAM_CHAT_ID: required('TELEGRAM_CHAT_ID'),

  // Chromium — auto-detected from ms-playwright cache, or set CHROMIUM_PATH.
  // Hanya generate-laporan.js yang masih perlu browser (render PDF);
  // submit-logbook.js murni HTTP.
  CHROMIUM: findChromium(),

};
