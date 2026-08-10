#!/usr/bin/env node
/**
 * test-e2e.js — End-to-end test suite for KP automation
 *
 * Usage:
 *   node test-e2e.js              # Run all tests
 *   node test-e2e.js --quick      # Skip slow tests (laporan, telegram)
 *   DRY_RUN=1 node test-e2e.js    # Skip actual submit + telegram
 *
 * Exit 0 = all passed, Exit 1 = failures
 */
const { spawnSync } = require('child_process');
const { chromium } = require('playwright-core');
const path = require('path');
const fs   = require('fs');
const cfg  = require('./config');

const DIR   = path.dirname(process.argv[1]);
const QUICK = process.argv.includes('--quick');
const DRY   = process.env.DRY_RUN === '1';

const results = [];

function log(icon, msg) { process.stderr.write(`${icon} ${msg}\n`); }

function pass(name, detail) {
  results.push({ name, ok: true, detail });
  log('\u2705', `${name}: ${detail}`);
}

function fail(name, detail) {
  results.push({ name, ok: false, detail });
  log('\u274c', `${name}: ${detail}`);
}

function warn(name, detail) {
  results.push({ name, ok: true, detail: `WARN \u2014 ${detail}`, warned: true });
  log('\u26a0\ufe0f', `${name}: ${detail}`);
}

function skip(name, reason) {
  results.push({ name, ok: true, detail: `SKIPPED \u2014 ${reason}`, skipped: true });
  log('\u23ed\ufe0f', `${name}: SKIPPED \u2014 ${reason}`);
}

// ══════════════════════════════════════════════════════════════════════════════
// Tests
// ══════════════════════════════════════════════════════════════════════════════

// ── 1. Network: PENS route exists ────────────────────────────────────────────
function testPensRoute() {
  const name = '1. PENS Route';
  try {
    const res = spawnSync('ip', ['route', 'show'], { encoding: 'utf8', timeout: 5000 });
    if (res.stdout.includes('202.9.85.72')) {
      pass(name, 'Route to 202.9.85.72 exists');
    } else {
      fail(name, 'No route to 202.9.85.72 \u2014 pens-route.service down?');
    }
  } catch (e) { fail(name, e.message); }
}

// ── 2. Network: PENS MIS reachable ───────────────────────────────────────────
function testPensReachable() {
  const name = '2. PENS MIS Reachable';
  try {
    const res = spawnSync('curl', [
      '-o', '/dev/null', '-w', '%{http_code}', '-s', '--connect-timeout', '10',
      'https://online.mis.pens.ac.id/',
    ], { encoding: 'utf8', timeout: 15000 });
    const code = res.stdout.trim();
    if (code === '200' || code === '302') {
      pass(name, `HTTP ${code}`);
    } else {
      fail(name, `HTTP ${code} \u2014 site may be down`);
    }
  } catch (e) { fail(name, e.message); }
}

// ── 3. Config: all required vars present ─────────────────────────────────────
function testConfig() {
  const name = '3. Config';
  const required = ['PENS_USERNAME', 'PENS_PASSWORD', 'TELEGRAM_TOKEN', 'TELEGRAM_CHAT_ID', 'CODEX_BIN'];
  const missing = required.filter(k => !cfg[k]);
  const student = ['nama', 'nrp', 'pt', 'dosen'].filter(k => !cfg.STUDENT[k]);
  if (missing.length === 0 && student.length === 0) {
    pass(name, `All required vars present, Codex: ${cfg.CODEX_BIN}`);
  } else {
    fail(name, `Missing: ${[...missing, ...student.map(s => `STUDENT.${s}`)].join(', ')}`);
  }
}

// ── 4. Codex CLI: auth + model works ─────────────────────────────────────────
function testCodexAuth() {
  const name = '4. Codex CLI Auth';
  try {
    const res = spawnSync(cfg.CODEX_BIN, [
      'exec', '--json', '--ephemeral', '--skip-git-repo-check',
      '-m', 'gpt-5.5', 'Respond with just: OK',
    ], { encoding: 'utf8', timeout: 30000 });

    const text = parseCodexOutput(res.stdout);
    if (text && /ok/i.test(text)) {
      pass(name, `gpt-5.5 responded: "${text}"`);
    } else {
      fail(name, `Unexpected output: ${(res.stdout || '').slice(0, 200)}`);
    }
  } catch (e) { fail(name, e.message); }
}

// ── 5. Chromium: launches OK ─────────────────────────────────────────────────
async function testChromium() {
  const name = '5. Chromium Launch';
  let browser;
  try {
    browser = await chromium.launch({
      executablePath: cfg.CHROMIUM,
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });
    const page = await browser.newPage();
    await page.goto('about:blank');
    pass(name, 'Chromium launched OK');
    await browser.close();
  } catch (e) {
    if (browser) await browser.close().catch(() => {});
    fail(name, e.message);
  }
}

// ── 6. GitLab API: fetch commits ─────────────────────────────────────────────
async function testGitlab() {
  const name = '6. GitLab API';
  if (!cfg.GITLAB_URL || !cfg.GITLAB_TOKEN) {
    skip(name, 'GITLAB_URL/GITLAB_TOKEN not set');
    return;
  }
  try {
    const https = require('https');
    const data = await new Promise((resolve, reject) => {
      https.get(`${cfg.GITLAB_URL}/api/v4/events?action=pushed&per_page=5`, {
        headers: { 'PRIVATE-TOKEN': cfg.GITLAB_TOKEN },
      }, res => {
        let d = ''; res.on('data', c => d += c);
        res.on('end', () => resolve(d));
      }).on('error', reject);
    });
    const events = JSON.parse(data);
    if (Array.isArray(events)) {
      pass(name, `API OK, ${events.length} recent push events`);
    } else {
      fail(name, `Response not array: ${data.slice(0, 100)}`);
    }
  } catch (e) { fail(name, e.message); }
}

// ── 7. generate-kegiatan.js: produces text ───────────────────────────────────
function testGenerateKegiatan() {
  const name = '7. Generate Kegiatan';
  try {
    const res = spawnSync('node', [`${DIR}/generate-kegiatan.js`], {
      encoding: 'utf8', timeout: 120000,
    });
    const text = res.stdout.split('\n')
      .filter(l => !l.startsWith('\u25c7') && !l.startsWith('\u2714'))
      .join('\n').trim();
    if (res.status === 0 && text.length >= 30) {
      pass(name, `${text.length} chars \u2014 "${text.slice(0, 80)}..."`);
    } else {
      fail(name, `exit ${res.status}, ${text.length} chars: ${(res.stderr || '').slice(0, 200)}`);
    }
  } catch (e) { fail(name, e.message); }
}

// ── 8. CAS Login: can authenticate ───────────────────────────────────────────
async function testCASLogin() {
  const name = '8. CAS Login';
  let browser;
  try {
    browser = await chromium.launch({
      executablePath: cfg.CHROMIUM,
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });
    const page = await browser.newPage();
    page.setDefaultTimeout(20000);

    await page.goto('https://login.pens.ac.id/cas/login?service=https%3A%2F%2Fonline.mis.pens.ac.id%2Findex.php%3FLogin%3D1%26halAwal%3D1', { waitUntil: 'domcontentloaded' });
    await page.fill('#username', cfg.PENS_USERNAME);
    await page.fill('#password', cfg.PENS_PASSWORD);
    await Promise.all([
      page.waitForURL('**/online.mis.pens.ac.id/**', { timeout: 20000 }),
      page.click('input[name="submit"]'),
    ]);

    const url = page.url();
    if (url.includes('online.mis.pens.ac.id')) {
      pass(name, `Logged in \u2192 ${url.slice(0, 60)}`);
    } else {
      fail(name, `Unexpected URL: ${url}`);
    }
    await browser.close();
  } catch (e) {
    if (browser) await browser.close().catch(() => {});
    fail(name, e.message);
  }
}

// ── 9. Form Load: logbook form accessible + elements present ─────────────────
async function testFormLoad() {
  const name = '9. Form Load';
  let browser;
  try {
    browser = await chromium.launch({
      executablePath: cfg.CHROMIUM,
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });
    const page = await browser.newPage();
    page.setDefaultTimeout(20000);

    // Login
    await page.goto('https://login.pens.ac.id/cas/login?service=https%3A%2F%2Fonline.mis.pens.ac.id%2Findex.php%3FLogin%3D1%26halAwal%3D1', { waitUntil: 'domcontentloaded' });
    await page.fill('#username', cfg.PENS_USERNAME);
    await page.fill('#password', cfg.PENS_PASSWORD);
    await Promise.all([
      page.waitForURL('**/online.mis.pens.ac.id/**', { timeout: 20000 }),
      page.click('input[name="submit"]'),
    ]);

    // Navigate to form
    const resp = await page.goto('https://online.mis.pens.ac.id/mEntry_Logbook_KP1.php', { waitUntil: 'domcontentloaded' });
    const status = resp ? resp.status() : 0;

    // Check if MIS backend is down (404 for all pages)
    if (status === 404) {
      const indexResp = await page.goto('https://online.mis.pens.ac.id/index.php', { waitUntil: 'domcontentloaded' });
      if (indexResp && indexResp.status() === 404) {
        warn(name, `MIS backend down (all pages 404) \u2014 likely maintenance`);
        await browser.close();
        return;
      }
      fail(name, `Form URL returns 404 but index works \u2014 URL may have changed`);
      await browser.close();
      return;
    }

    // Check form elements
    const checks = ['#tahun', '#cbSemester', '#minggu', '#kegiatan', 'input[name="Button"]'];
    const found = [];
    for (const sel of checks) {
      if (await page.$(sel)) found.push(sel);
    }

    if (found.length === checks.length) {
      pass(name, `All ${checks.length} form elements found`);
    } else {
      const missing = checks.filter(c => !found.includes(c));
      fail(name, `Missing elements: ${missing.join(', ')}`);
    }
    await browser.close();
  } catch (e) {
    if (browser) await browser.close().catch(() => {});
    fail(name, e.message);
  }
}

// ── 10. Telegram: can send message ───────────────────────────────────────────
async function testTelegram() {
  const name = '10. Telegram';
  if (DRY) { skip(name, 'DRY_RUN=1'); return; }
  try {
    const { sendMessage } = require('./telegram');
    const res = await sendMessage('\ud83e\uddea E2E test \u2014 telegram OK');
    const parsed = JSON.parse(res);
    if (parsed.ok) {
      pass(name, 'Message sent');
    } else {
      fail(name, `API error: ${parsed.description || res.slice(0, 100)}`);
    }
  } catch (e) { fail(name, e.message); }
}

// ── 11. generate-laporan.js (slow) ───────────────────────────────────────────
function testGenerateLaporan() {
  const name = '11. Generate Laporan';
  if (QUICK) { skip(name, '--quick'); return; }
  try {
    const res = spawnSync('node', [`${DIR}/generate-laporan.js`], {
      encoding: 'utf8', timeout: 300000,
      env: { ...process.env, MINGGU_OVERRIDE: '22' },
    });
    const output = res.stdout.trim();
    if (res.status === 0 && output.endsWith('.pdf') && fs.existsSync(output)) {
      const size = fs.statSync(output).size;
      pass(name, `PDF created: ${path.basename(output)} (${(size/1024).toFixed(0)}KB)`);
    } else {
      fail(name, `exit ${res.status}: ${(res.stderr || '').slice(-300)}`);
    }
  } catch (e) { fail(name, e.message); }
}

// ══════════════════════════════════════════════════════════════════════════════
// Helpers
// ══════════════════════════════════════════════════════════════════════════════
function parseCodexOutput(stdout) {
  if (!stdout) return null;
  for (const line of stdout.trim().split('\n')) {
    try {
      const obj = JSON.parse(line);
      if (obj.type === 'item.completed' && obj.item?.text) return obj.item.text.trim();
    } catch {}
  }
  return null;
}

// ══════════════════════════════════════════════════════════════════════════════
// Runner
// ══════════════════════════════════════════════════════════════════════════════
async function main() {
  log('\ud83d\udd2c', `E2E Test Suite \u2014 ${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}`);
  log('\u2699\ufe0f', `Mode: ${QUICK ? 'QUICK' : 'FULL'}${DRY ? ' + DRY_RUN' : ''}\n`);

  // Fast checks
  testPensRoute();
  testPensReachable();
  testConfig();
  testCodexAuth();
  await testChromium();
  await testGitlab();

  // Medium — kegiatan generation (calls Codex CLI)
  testGenerateKegiatan();

  // Slow — browser tests
  await testCASLogin();
  await testFormLoad();

  // Optional
  await testTelegram();
  testGenerateLaporan();

  // ── Summary ──────────────────────────────────────────────────────────────
  const passed  = results.filter(r => r.ok && !r.skipped && !r.warned).length;
  const warned  = results.filter(r => r.warned).length;
  const failed  = results.filter(r => !r.ok).length;
  const skipped = results.filter(r => r.skipped).length;
  const total   = results.length;

  log('', '');
  log('\ud83d\udcca', `Results: ${passed}/${total} passed, ${warned} warned, ${failed} failed, ${skipped} skipped`);

  if (failed > 0) {
    log('', '');
    log('\ud83d\udca5', 'FAILURES:');
    results.filter(r => !r.ok).forEach(r => log('  ', `${r.name}: ${r.detail}`));
  }
  if (warned > 0) {
    log('', '');
    log('\u26a0\ufe0f', 'WARNINGS:');
    results.filter(r => r.warned).forEach(r => log('  ', `${r.name}: ${r.detail}`));
  }

  process.exit(failed > 0 ? 1 : 0);
}

main().catch(e => {
  log('\ud83d\udca5', `Unhandled: ${e.message}`);
  process.exit(1);
});
