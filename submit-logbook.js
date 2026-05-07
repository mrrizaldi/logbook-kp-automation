#!/usr/bin/env node
/**
 * submit-logbook.js — Playwright direct automation for KP1 logbook
 * Exit 0 = success, Exit 1 = error, Exit 2 = already submitted
 */
const { chromium } = require('playwright-core');
const path = require('path');
const { execSync } = require('child_process');
const cfg = require('./config');
const { sendMessage } = require('./telegram');

const CHROMIUM = cfg.CHROMIUM;
const DIR      = path.dirname(process.argv[1]);
const CAS_URL  = 'https://login.pens.ac.id/cas/login?service=https%3A%2F%2Fonline.mis.pens.ac.id%2Findex.php%3FLogin%3D1%26halAwal%3D1';
const FORM_URL = 'https://online.mis.pens.ac.id/mEntry_Logbook_KP1.php';
const KP_START = cfg.KP_START;

function getMinggu() {
  const now = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Jakarta' }));
  const day = now.getDay();
  const monday = new Date(now);
  monday.setDate(now.getDate() - (day === 0 ? 6 : day - 1));
  monday.setHours(0, 0, 0, 0);
  return Math.min(Math.floor((monday - KP_START) / (7 * 86400000)) + 1, 24);
}

function getKegiatan() {
  try {
    return execSync(`node ${DIR}/generate-kegiatan.js`, { timeout: 30000 })
      .toString().split('\n').filter(l => !l.startsWith('\u25c7') && !l.startsWith('\u2714')).join('\n').trim();
  } catch {
    return 'Melakukan kegiatan Kerja Praktik di perusahaan sesuai jadwal yang telah ditentukan.';
  }
}

async function run() {
  const minggu   = getMinggu();
  const kegiatan = getKegiatan();
  process.stderr.write(`Minggu: ${minggu}\nKegiatan: ${kegiatan.slice(0,80)}...\n`);

  const browser = await chromium.launch({
    executablePath: CHROMIUM,
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(30000);

  try {
    // ── Step 1: CAS login ────────────────────────────────────────────────────
    process.stderr.write('Step 1: CAS login...\n');
    await page.goto(CAS_URL, { waitUntil: 'domcontentloaded' });
    await page.fill('#username', cfg.PENS_USERNAME);
    await page.fill('#password', cfg.PENS_PASSWORD);

    await Promise.all([
      page.waitForURL('**/online.mis.pens.ac.id/**', { timeout: 30000 }),
      page.click('input[name="submit"]'),
    ]);

    process.stderr.write(`Logged in → ${page.url()}\n`);

    // ── Step 2: Navigate to form ─────────────────────────────────────────────
    process.stderr.write('Step 2: Navigate to form...\n');
    await page.goto(FORM_URL, { waitUntil: 'domcontentloaded' });

    const bodyText = await page.innerText('body').catch(() => '');
    if (/sudah mengisi|Data sudah ada|already|duplicate/i.test(bodyText)) {
      process.stdout.write('already submitted');
      await sendMessage(`\u2139\ufe0f Logbook minggu ${minggu} sudah dikumpulkan sebelumnya.`).catch(() => {});
      process.exit(2);
    }
    if (/harus login|login/i.test(page.url())) {
      throw new Error('Redirected to login — session invalid');
    }

    // ── Step 3: Fill form ────────────────────────────────────────────────────
    process.stderr.write('Step 3: Fill form...\n');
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

    // ── Step 4: Submit ───────────────────────────────────────────────────────
    process.stderr.write('Step 4: Submit...\n');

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

    const result = await page.innerText('body').catch(() => '');
    const shot   = path.join(DIR, `logbook-${new Date().toISOString().slice(0,10)}.png`);
    await page.screenshot({ path: shot });
    process.stderr.write(`Screenshot: ${shot}\nDialog: ${dialogMessage}\nResult: ${result.slice(0,300)}\n`);

    await browser.close();
    process.stdout.write(`success: minggu ${minggu}`);
    await sendMessage(`\u2705 Logbook minggu ${minggu} berhasil dikumpulkan!`).catch(() => {});
    process.exit(0);

  } catch (e) {
    const shot = path.join(DIR, `logbook-error-${Date.now()}.png`);
    await page.screenshot({ path: shot }).catch(() => {});
    await browser.close();
    process.stderr.write(`Error: ${e.message}\n`);
    process.stdout.write(`error: ${e.message}`);
    await sendMessage(`\u274c Logbook error: ${e.message}`).catch(() => {});
    process.exit(1);
  }
}

run();
