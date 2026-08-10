#!/usr/bin/env node
/**
 * submit-logbook.js — Playwright direct automation for KP1 logbook
 * Exit 0 = success, Exit 1 = error, Exit 2 = already submitted
 *
 * Monitoring: sends Telegram alert on ANY failure with step detail.
 * Validation: blocks submit if kegiatan generation fails.
 * Verification: checks "Simpan Data Berhasil" after submit.
 */
const { chromium } = require('playwright-core');
const path = require('path');
const fs   = require('fs');
const { execSync } = require('child_process');
const cfg = require('./config');
const { sendMessage, sendAlert } = require('./telegram');

const CHROMIUM   = cfg.CHROMIUM;
const DIR        = path.dirname(process.argv[1]);
const STATE_FILE = path.join(DIR, '.last-submitted');
const CAS_URL    = 'https://login.pens.ac.id/cas/login?service=https%3A%2F%2Fonline.mis.pens.ac.id%2Findex.php%3FLogin%3D1%26halAwal%3D1';
const FORM_URL   = 'https://online.mis.pens.ac.id/mEntry_Logbook_KP1.php';
const KP_START   = cfg.KP_START;

// ── Steps for tracking ───────────────────────────────────────────────────────
const STEPS = {
  KEGIATAN: '1/6 Generate Kegiatan',
  CAS_LOGIN: '2/6 CAS Login',
  NAVIGATE: '3/6 Navigate to Form',
  FILL_FORM: '4/6 Fill Form',
  SUBMIT: '5/6 Submit Form',
  VERIFY: '6/6 Verify Success',
};

function getMinggu() {
  const now = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Jakarta' }));
  const day = now.getDay();
  const monday = new Date(now);
  monday.setDate(now.getDate() - (day === 0 ? 6 : day - 1));
  monday.setHours(0, 0, 0, 0);
  return Math.min(Math.floor((monday - KP_START) / (7 * 86400000)) + 1, 24);
}

function getKegiatan() {
  const result = require('child_process').spawnSync(
    'node', [`${DIR}/generate-kegiatan.js`],
    { encoding: 'utf8', timeout: 90000 }
  );

  if (result.status !== 0) {
    throw new Error(`generate-kegiatan exit ${result.status}: ${(result.stderr || '').trim().slice(0, 300)}`);
  }

  const text = result.stdout.split('\n')
    .filter(l => !l.startsWith('\u25c7') && !l.startsWith('\u2714'))
    .join('\n').trim();

  if (text.length < 30) {
    throw new Error(`Kegiatan terlalu pendek (${text.length} chars): "${text.slice(0, 100)}"`);
  }
  return text;
}

async function run() {
  let currentStep = STEPS.KEGIATAN;
  let browser = null;
  let page = null;

  try {
    // ── Idempotency guard ──────────────────────────────────────────────────
    const todayWIB = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
    try {
      const lastDate = fs.readFileSync(STATE_FILE, 'utf8').trim();
      if (lastDate === todayWIB) {
        const minggu = getMinggu();
        process.stderr.write(`Idempotency guard: already submitted today (${todayWIB})\n`);
        process.stdout.write('already submitted');
        await sendMessage(`\u2139\ufe0f Logbook minggu ${minggu} sudah dikumpulkan sebelumnya.`).catch(() => {});
        process.exit(2);
      }
    } catch { /* state file doesn't exist yet */ }

    const minggu = getMinggu();

    // ── Step 1: Generate kegiatan (BLOCKS on failure) ────────────────────────
    currentStep = STEPS.KEGIATAN;
    process.stderr.write(`${currentStep}...\n`);
    const kegiatan = getKegiatan();
    process.stderr.write(`Kegiatan OK (${kegiatan.length} chars): ${kegiatan.slice(0, 80)}...\n`);

    // ── Step 2: CAS login ────────────────────────────────────────────────────
    currentStep = STEPS.CAS_LOGIN;
    process.stderr.write(`${currentStep}...\n`);

    browser = await chromium.launch({
      executablePath: CHROMIUM,
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });
    page = await browser.newPage();
    page.setDefaultTimeout(30000);

    await page.goto(CAS_URL, { waitUntil: 'domcontentloaded' });
    await page.fill('#username', cfg.PENS_USERNAME);
    await page.fill('#password', cfg.PENS_PASSWORD);

    await Promise.all([
      page.waitForURL('**/online.mis.pens.ac.id/**', { timeout: 30000 }),
      page.click('input[name="submit"]'),
    ]);
    process.stderr.write(`Logged in → ${page.url()}\n`);

    // ── Step 3: Navigate to form ─────────────────────────────────────────────
    currentStep = STEPS.NAVIGATE;
    process.stderr.write(`${currentStep}...\n`);
    await page.goto(FORM_URL, { waitUntil: 'domcontentloaded' });

    if (/harus login|login/i.test(page.url()) && !page.url().includes('online.mis.pens.ac.id')) {
      throw new Error('Redirected to login — session invalid');
    }

    // ── Step 4: Fill form ────────────────────────────────────────────────────
    currentStep = STEPS.FILL_FORM;
    process.stderr.write(`${currentStep}...\n`);
    await page.selectOption('#tahun',      cfg.TAHUN);
    await page.selectOption('#cbSemester', cfg.KP_SEMESTER);
    await page.selectOption('#minggu',     String(minggu));
    await page.fill('#jam_mulai',  '09:00');
    await page.fill('#jam_selesai','17:00');
    await page.fill('#kegiatan',   kegiatan);
    await page.click('#sesuai_kuliah1');
    await page.waitForTimeout(1500);
    await page.selectOption('#matakuliah', cfg.MATAKULIAH_ID);
    if (!await page.isChecked('#Setuju')) await page.check('#Setuju');

    // ── Step 5: Submit ───────────────────────────────────────────────────────
    currentStep = STEPS.SUBMIT;
    process.stderr.write(`${currentStep}...\n`);

    let dialogMessage = '';
    page.on('dialog', async dialog => {
      dialogMessage = dialog.message();
      process.stderr.write(`Dialog: ${dialogMessage}\n`);
      await dialog.accept();
    });

    const navPromise = page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => null);
    await page.click('input[name="Button"]');
    await navPromise;
    await page.waitForTimeout(3000);

    // ── Step 6: Verify success ───────────────────────────────────────────────
    currentStep = STEPS.VERIFY;
    process.stderr.write(`${currentStep}...\n`);

    const bodyText = await page.innerText('body').catch(() => '');
    const shot = path.join(DIR, `logbook-${new Date().toISOString().slice(0, 10)}.png`);
    await page.screenshot({ path: shot });

    if (!/Simpan Data Berhasil|Data berhasil|Berhasil/i.test(bodyText)) {
      // Check if it's a duplicate submission detected server-side
      if (/sudah mengisi|Data sudah ada|already|duplicate/i.test(bodyText)) {
        fs.writeFileSync(STATE_FILE, todayWIB);
        process.stdout.write('already submitted');
        await sendMessage(`\u2139\ufe0f Logbook minggu ${minggu} sudah dikumpulkan sebelumnya (detected server-side).`).catch(() => {});
        await browser.close();
        process.exit(2);
      }

      // Genuine failure — form didn't save
      throw new Error(
        `Verifikasi gagal: teks "Simpan Data Berhasil" tidak ditemukan.\n` +
        `Body (200 chars): ${bodyText.slice(0, 200)}\n` +
        `Dialog: ${dialogMessage || '(none)'}`
      );
    }

    // ── Success ──────────────────────────────────────────────────────────────
    await browser.close();
    fs.writeFileSync(STATE_FILE, todayWIB);
    process.stderr.write(`SUCCESS: Logbook minggu ${minggu} submitted\n`);
    process.stdout.write(`success: minggu ${minggu}`);
    await sendMessage(`\u2705 Logbook minggu ${minggu} berhasil dikumpulkan!\n\n<b>Kegiatan:</b>\n${kegiatan}`).catch(() => {});
    process.exit(0);

  } catch (e) {
    const shot = path.join(DIR, `logbook-error-${Date.now()}.png`);
    if (page) await page.screenshot({ path: shot }).catch(() => {});
    if (browser) await browser.close();

    process.stderr.write(`FAILED at ${currentStep}: ${e.message}\n`);
    process.stdout.write(`error: ${e.message}`);

    await sendAlert('submit-logbook', currentStep, e.message, {
      screenshot: path.basename(shot),
    }).catch(() => {});

    process.exit(1);
  }
}

run();
