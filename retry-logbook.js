#!/usr/bin/env node
/**
 * retry-logbook.js — Hourly retry wrapper for submit-logbook.js
 * Silently exits if already submitted today (no Telegram noise).
 * Runs submit-logbook.js only if not yet submitted.
 */
const fs   = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const DIR        = path.dirname(process.argv[1]);
const STATE_FILE = path.join(DIR, '.last-submitted');
const todayWIB   = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });

try {
  const last = fs.readFileSync(STATE_FILE, 'utf8').trim();
  if (last === todayWIB) {
    process.stderr.write(`retry-logbook: already submitted today (${todayWIB}), skip.\n`);
    process.exit(0);
  }
} catch { /* state file doesn't exist yet */ }

process.stderr.write(`retry-logbook: not yet submitted today (${todayWIB}), running submit-logbook.js...\n`);
const result = spawnSync('node', [path.join(DIR, 'submit-logbook.js')], { stdio: 'inherit' });
process.exit(result.status ?? 1);
