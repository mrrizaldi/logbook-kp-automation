#!/usr/bin/env node
/**
 * github-commits.js — commits authored by GITHUB_AUTHOR on a given WIB day.
 *
 *   node github-commits.js            # hari ini (WIB)
 *   node github-commits.js 2026-08-10
 *   node github-commits.js 2026-08-10 2026-08-14   # rentang Senin-Jumat
 *
 * stdout: JSON [{ repo, message }]   stderr: progress
 * Exit 0 even when there are no commits — an empty day is a valid answer.
 * Exit 1 only when gh itself failed; never silently degrade to [].
 *
 * Auth comes from ~/.config/gh/hosts.yml via the gh CLI, so no token in .env.
 */
'use strict';

const path = require('path');
const { spawnSync } = require('child_process');
require('dotenv').config({ path: path.join(__dirname, '.env'), quiet: true });

const GH     = '/usr/bin/gh';
const REPOS  = (process.env.GITHUB_REPOS || '').split(',').map(s => s.trim()).filter(Boolean);
const AUTHOR = process.env.GITHUB_AUTHOR || '';

const log = (...a) => process.stderr.write(a.join(' ') + '\n');

/** Today in Asia/Jakarta as YYYY-MM-DD. en-CA is ISO regardless of host locale. */
const todayJakarta = () =>
  new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });

/**
 * Explicit +07:00 on both ends. Not toISOString(): that emits UTC, which walks
 * the window 7 hours back and drags in the previous evening's commits.
 */
function windowWIB(day, endDay = day) {
  for (const d of [day, endDay]) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new Error(`Tanggal tidak valid: ${d}`);
  }
  if (endDay < day) throw new Error(`Rentang terbalik: ${day} sampai ${endDay}`);
  return { since: `${day}T00:00:00+07:00`, until: `${endDay}T23:59:59+07:00` };
}

function ghApi(endpoint) {
  const res = spawnSync(GH, ['api', endpoint], { encoding: 'utf8', timeout: 60000 });
  if (res.error) throw new Error(`gh tidak bisa dijalankan: ${res.error.message}`);
  if (res.status !== 0) {
    throw new Error(`gh api gagal (exit ${res.status}) untuk ${endpoint}\n`
                    + `stderr: ${(res.stderr || '').trim()}`);
  }
  return JSON.parse(res.stdout);
}

/**
 * Squash merges land on main as the original subject plus " (#6)", so the same
 * work would otherwise be counted twice — once on its branch, once on main.
 */
const dedupKey = subject => subject.replace(/\s*\(#\d+\)\s*$/, '').toLowerCase();

function collect(day, endDay = day) {
  const { since, until } = windowWIB(day, endDay);
  const seen = new Set();
  const out = [];

  for (const repo of REPOS) {
    // /commits defaults to the default branch only. A day's work usually sits
    // on an unmerged feature branch, so every branch is swept.
    const branches = ghApi(`repos/${repo}/branches?per_page=100`).map(b => b.name);
    log(`${repo}: ${branches.length} branch — ${branches.join(', ')}`);

    for (const branch of branches) {
      const endpoint = `repos/${repo}/commits`
        + `?sha=${encodeURIComponent(branch)}`
        + `&author=${encodeURIComponent(AUTHOR)}`
        + `&since=${encodeURIComponent(since)}&until=${encodeURIComponent(until)}`
        + `&per_page=100`;
      const commits = ghApi(endpoint);
      if (!commits.length) continue;
      log(`  [${branch}] ${commits.length} commit`);

      for (const c of commits) {
        const subject = (c.commit?.message || '').split('\n')[0].trim();
        if (!subject || subject.startsWith('Merge ')) continue;
        const key = dedupKey(subject);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ repo, branch, sha: c.sha, message: subject, date: c.commit.author.date });
      }
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

function selfTest() {
  const assert = require('assert');
  assert.deepStrictEqual(windowWIB('2026-08-10'),
    { since: '2026-08-10T00:00:00+07:00', until: '2026-08-10T23:59:59+07:00' });
  assert.deepStrictEqual(windowWIB('2026-08-10', '2026-08-14'),
    { since: '2026-08-10T00:00:00+07:00', until: '2026-08-14T23:59:59+07:00' },
    'rentang Senin-Jumat untuk laporan mingguan');
  assert.throws(() => windowWIB('10-08-2026'), /tidak valid/);
  assert.throws(() => windowWIB('2026-08-14', '2026-08-10'), /terbalik/);
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(todayJakarta()));
  assert.strictEqual(dedupKey('feat(db): record which account a payment went to (#6)'),
                     dedupKey('feat(db): record which account a payment went to'),
                     'squash di main = commit aslinya di branch');
  assert.notStrictEqual(dedupKey('feat: satu hal'), dedupKey('feat: hal lain'));
  console.log('self-test OK');
}

function assertConfigured() {
  if (!REPOS.length) throw new Error('GITHUB_REPOS kosong di .env');
  if (!AUTHOR)       throw new Error('GITHUB_AUTHOR kosong di .env');
}

// require.main guard: generate-laporan.js me-require modul ini untuk jendela
// Senin-Jumat, dan tanpa guard blok CLI di bawah ikut jalan saat di-require.
if (require.main === module) {
  if (process.argv.includes('--self-test')) {
    selfTest();
  } else {
    try {
      assertConfigured();
      const args = process.argv.slice(2).filter(a => !a.startsWith('--'));
      const day    = args[0] || todayJakarta();
      const endDay = args[1] || day;
      log(`${day} sampai ${endDay} WIB \u00b7 repo: ${REPOS.join(', ')} \u00b7 author: ${AUTHOR}`);
      const commits = collect(day, endDay);
      log(`${commits.length} commit setelah buang merge dan duplikat`);
      process.stdout.write(JSON.stringify(commits, null, 2) + '\n');
    } catch (e) {
      log(`GAGAL: ${e.message}`);
      process.exit(1);
    }
  }
}

module.exports = { collect, windowWIB, todayJakarta, assertConfigured };
