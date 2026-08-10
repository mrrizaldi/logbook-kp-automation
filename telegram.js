/**
 * telegram.js — Monitoring notifications for KP automation
 */
const https = require('https');
const fs    = require('fs');
const path  = require('path');
const cfg   = require('./config');

const TOKEN   = cfg.TELEGRAM_TOKEN;
const CHAT_ID = cfg.TELEGRAM_CHAT_ID;

/**
 * sendMessage(text, token?) — token defaults to the monitoring bot so existing
 * callers keep working; submit-logbook.js passes TELEGRAM_LOGBOOK_TOKEN.
 * Has a hard timeout: a hung notification must never hold up a submit.
 */
function sendMessage(text, token = TOKEN) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ chat_id: CHAT_ID, text, parse_mode: 'HTML' });
    const req = https.request({
      hostname: 'api.telegram.org',
      path: `/bot${token}/sendMessage`,
      method: 'POST',
      timeout: 15000,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, res => {
      let d = ''; res.on('data', c => d += c);
      res.on('end', () => resolve({ status: res.statusCode, body: d }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout 15s ke api.telegram.org')));
    req.on('error', reject);
    req.write(body); req.end();
  });
}

/** GET helper for getMe / getWebhookInfo. Never logs the token. */
function api(method, token = TOKEN) {
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: 'api.telegram.org', path: `/bot${token}/${method}`,
      method: 'GET', timeout: 15000,
    }, res => {
      let d = ''; res.on('data', c => d += c);
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch { resolve({ raw: d }); } });
    });
    req.on('timeout', () => req.destroy(new Error('timeout 15s ke api.telegram.org')));
    req.on('error', reject);
    req.end();
  });
}

function sendDocument(filePath, caption = '') {
  return new Promise((resolve, reject) => {
    const boundary = `boundary${Date.now()}`;
    const filename  = path.basename(filePath);
    const fileData  = fs.readFileSync(filePath);

    const head = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="chat_id"\r\n\r\n${CHAT_ID}\r\n`),
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="caption"\r\n\r\n${caption}\r\n`),
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="document"; filename="${filename}"\r\nContent-Type: application/pdf\r\n\r\n`),
    ]);
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
    const body = Buffer.concat([head, fileData, tail]);

    const req = https.request({
      hostname: 'api.telegram.org',
      path: `/bot${TOKEN}/sendDocument`,
      method: 'POST',
      headers: {
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        'Content-Length': body.length,
      },
    }, res => {
      let d = ''; res.on('data', c => d += c);
      res.on('end', () => resolve(d));
    });
    req.on('error', reject);
    req.write(body); req.end();
  });
}

/**
 * sendAlert — Structured failure notification
 * @param {string} script - Script name (e.g. 'submit-logbook')
 * @param {string} step   - Which step failed (e.g. 'CAS Login')
 * @param {string} error  - Error message
 * @param {object} [extra] - Optional extra context
 * @param {string} [extra.detail] - Additional detail text
 * @param {string} [extra.screenshot] - Screenshot filename
 */
function sendAlert(script, step, error, extra = {}) {
  const lines = [
    `\u274c <b>[${script}]</b> GAGAL`,
    `\u{1F4CD} Step: ${step}`,
    `\u{1F6A8} Error: ${error}`,
  ];
  if (extra.detail) lines.push(`\u{1F4CB} Detail: ${extra.detail}`);
  if (extra.screenshot) lines.push(`\u{1F4F8} Screenshot: ${extra.screenshot}`);
  lines.push(`\u{1F552} ${new Date().toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}`);
  return sendMessage(lines.join('\n'));
}

module.exports = { sendMessage, sendDocument, sendAlert, api };
