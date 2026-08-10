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

  // KP schedule
  KP_START     : new Date(`${required('KP_START')}T00:00:00+07:00`),
  KP_SEMESTER  : process.env.KP_SEMESTER   || '2',
  MATAKULIAH_ID: process.env.MATAKULIAH_ID || '204693',
  TAHUN        : process.env.TAHUN         || '2025',

  // GitLab (for commit-based kegiatan & laporan; leave blank to skip)
  GITLAB_URL  : process.env.GITLAB_URL   || '',
  GITLAB_TOKEN: process.env.GITLAB_TOKEN || '',

  // Telegram bot
  TELEGRAM_TOKEN  : required('TELEGRAM_TOKEN'),
  // Separate bot for the logbook, so monitoring's long-polling stays untouched.
  TELEGRAM_LOGBOOK_TOKEN: process.env.TELEGRAM_LOGBOOK_TOKEN || '',
  TELEGRAM_CHAT_ID: required('TELEGRAM_CHAT_ID'),

  // Chromium — auto-detected from ms-playwright cache, or set CHROMIUM_PATH.
  // Only generate-laporan.js and test-e2e.js still need a browser;
  // submit-logbook.js is pure HTTP.
  CHROMIUM: findChromium(),

  // DEAD PATH, kept only so generate-laporan.js fails the way it already did.
  // ~/.nvm was deleted, so this binary does not exist. That script has not been
  // migrated to llm.js yet — see CLAUDE.md "Yang belum dikerjakan".
  CODEX_BIN: process.env.CODEX_BIN ||
    `${process.env.HOME}/.nvm/versions/node/v22.20.0/bin/codex`,

};
