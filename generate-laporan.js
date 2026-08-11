#!/usr/bin/env node
/**
 * generate-laporan.js — Laporan Mingguan KP sebagai PDF.
 *
 *   node generate-laporan.js --dry-run      # render PDF, TIDAK kirim apa pun
 *   node generate-laporan.js --notify-only  # render PDF + kabar TEKS saja (dipakai timer)
 *
 * Commit: github-commits.js (semua branch, Senin 00:00 – Jumat 23:59 WIB).
 * LLM   : Sumopod lewat llm.js.
 *
 * Model laporan sengaja BEDA dari kegiatan harian: ringkasan + 2 paragraf latar
 * belakang + tabel 3 baris + 3 section @2 paragraf + 2 cuplikan TypeScript +
 * 4 bullet + 2 paragraf penutup, dan token reasoning ikut dipotong max_tokens.
 * Terukur: percobaan pada plafon 8192 gagal berulang dengan
 * finish_reason=length. Yang menentukan bukan nama modelnya melainkan
 * max_output_tokens-nya — cek /v1/models sebelum mengganti model di sini.
 *
 * sanitize.js TIDAK dipakai di sini. Pembuangan tanda baca itu milik field
 * kegiatan di form MIS; laporan adalah PDF terpisah yang justru butuh tanda baca.
 */

const fs     = require('fs');
const path   = require('path');
const { chromium } = require('playwright-core');
const cfg    = require('./config');
const { askJson } = require('./llm');
const { collect, assertConfigured } = require('./github-commits');
const { collectSnippets, normalise } = require('./code-snippets');
const { sendDocument, sendAlert } = require('./telegram');

// ── Config ────────────────────────────────────────────────────────────────
// deepseek-v4-PRO, bukan flash. Cek /v1/models: flash punya
// max_output_tokens 8192 — plafon yang sama dengan MiniMax, jadi memintanya
// 16000 hanya dijepit server dan gagal sebagai JSON terpotong. Pro 65535.
const MODEL_LAPORAN = 'deepseek-v4-pro';
// Terukur naik seiring project-knowledge.md tumbuh: 8.599 -> 11.001 -> 14.023
// token untuk minggu yang sama. Plafon 16.000 tinggal sedikit sisa, dan
// mentoknya berupa laporan tidak terbit. Pro sanggup 65.535, jadi kelonggaran
// ini gratis.
const MAX_TOKENS    = 32000;
const CHROMIUM      = cfg.CHROMIUM;
const DIR           = __dirname;
const LOGO_B64      = fs.readFileSync(path.join(DIR, 'pens-logo.png')).toString('base64');

const STUDENT  = cfg.STUDENT;
const KP_START = cfg.KP_START;
// Periode 3 Agustus - 23 Oktober 2026 berjalan 12 minggu. Periode lalu 24.
const MINGGU_MAX = Number(process.env.KP_MINGGU_MAX || 12);

// ── Project Knowledge ──────────────────────────────────────────────────
let PROJECT_KNOWLEDGE = '';
const pkPath = path.join(DIR, 'project-knowledge.md');
if (fs.existsSync(pkPath)) PROJECT_KNOWLEDGE = fs.readFileSync(pkPath, 'utf8');

// ── Helpers ───────────────────────────────────────────────────────────────────
// Semua tanggal dihitung sebagai tanggal sipil (Date pada UTC tengah malam)
// lalu ditampilkan di Asia/Jakarta. Mencampur Date waktu-lokal dengan
// toLocaleString adalah sumber bug geser-satu-hari yang sudah pernah kena.
const ymd     = d => d.toISOString().slice(0, 10);
const civil   = str => { const [y, m, d] = str.split('-').map(Number);
                         return new Date(Date.UTC(y, m - 1, d)); };
const addDays = (d, n) => new Date(d.getTime() + n * 86400000);
const todayJakarta = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });

const KP_START_YMD = KP_START.toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
const mondayOf = d => addDays(d, -((d.getUTCDay() + 6) % 7));

function getWeekBounds() {
  const monday = process.env.MINGGU_OVERRIDE
    ? addDays(mondayOf(civil(KP_START_YMD)), (parseInt(process.env.MINGGU_OVERRIDE, 10) - 1) * 7)
    : mondayOf(civil(todayJakarta()));
  return { monday, friday: addDays(monday, 4) };
}

function getMinggu() {
  if (process.env.MINGGU_OVERRIDE) return parseInt(process.env.MINGGU_OVERRIDE, 10);
  const n = Math.floor((getWeekBounds().monday - mondayOf(civil(KP_START_YMD)))
                       / (7 * 86400000)) + 1;
  // Dulu di-clamp Math.min(n, 24), yang diam-diam menerbitkan laporan berlabel
  // "KP 24" selamanya. Lebih baik berhenti dan menyebut sebabnya.
  if (n < 1 || n > MINGGU_MAX) {
    throw new Error(`Minggu terhitung ${n}, di luar rentang 1-${MINGGU_MAX}. KP_START di .env `
      + `(${KP_START_YMD}) masih periode KP lalu. Perbaiki KP_START, atau jalankan `
      + `dengan MINGGU_OVERRIDE=N.`);
  }
  return n;
}

function fmtDate(d) {
  return d.toLocaleDateString('id-ID', {
    day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Jakarta',
  });
}

// ── Syntax highlight (safe: keyword-only after HTML escape) ───────────────────
function hl(raw) {
  const e = raw.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  return e
    .replace(/\b(const|let|var|function|async|await|return|if|else|for|of|in|new|interface|type|class|extends|implements|import|export|from|default|public|private|protected|static|readonly|void|true|false|null|undefined|throw|try|catch|switch|case|break|continue|enum|string|number|boolean|object)\b/g,
      '<span class="kw">$1</span>')
    .replace(/(\/\/[^\n]*)/g, '<span class="cmt">$1</span>');
}

// ── Commit GitHub ─────────────────────────────────────────────────────────
/** Sapu SEMUA branch: pekerjaan yang belum di-merge tetap harus terlihat. */
function getWeekCommits() {
  assertConfigured();
  const { monday, friday } = getWeekBounds();
  return collect(ymd(monday), ymd(friday))
    .map(c => ({ project: c.repo, message: c.message, sha: c.sha }));
}

// ── Report generation via Sumopod ──────────────────────────────────────────────
/**
 * Model tetap bisa mengubah kode diam-diam walau diminta menyalin persis, jadi
 * hasilnya dicocokkan dengan potongan asli, bukan dipercaya.
 *
 * Cuplikan yang captionnya bukan path sungguhan DIBUANG, tidak ditambal:
 * lebih baik laporan kehilangan satu cuplikan daripada memuat kode karangan
 * yang tampak diambil dari berkas nyata.
 */
function enforceSnippets(report, snippets) {
  const byPath = new Map(snippets.map(s => [s.path, s]));
  const notes = [];
  for (const sec of report.sections || []) {
    const c = sec.cuplikanKode;
    if (!c) continue;
    const orig = byPath.get((c.listingCaption || '').trim());
    if (!orig) {
      notes.push(`caption "${c.listingCaption}" bukan path yang diberikan — cuplikan dibuang`);
      sec.cuplikanKode = null;
      continue;
    }
    if (normalise(c.kode) !== normalise(orig.code)) {
      notes.push(`kode ${orig.path} diubah model — ditimpa dengan aslinya`);
      c.kode = orig.code;
    }
    // Provenance ikut tercetak: pembaca bisa membuka commit itu dan mencocokkan.
    c.listingCaption = `${orig.path} @ ${orig.sha.slice(0, 7)}`;
  }
  return notes;
}

const SYSTEM_LAPORAN = 'Kamu menulis laporan mingguan Kerja Praktek mahasiswa Teknik '
  + 'Informatika dalam Bahasa Indonesia formal dan teknis. Balas HANYA satu objek '
  + 'JSON valid sesuai schema yang diberikan, tanpa teks lain.';

/**
 * Model mengabaikan schema diam-diam, jadi bentuknya diperiksa di sini, bukan
 * dipercaya. Menolak, bukan menambal: laporan setengah jadi lebih buruk
 * daripada laporan yang tidak terbit.
 */
function validateReport(r, snippetCount = 0) {
  const bad = [];
  const sec = Array.isArray(r.sections) ? r.sections : [];
  if (!r.ringkasan)                       bad.push('ringkasan kosong');
  if (!r.latarBelakang?.paragraf1 ||
      !r.latarBelakang?.paragraf2)        bad.push('latarBelakang kurang paragraf');
  if (sec.length !== 3)                   bad.push(`sections ${sec.length}, harus 3`);
  // Cuplikan hanya diwajibkan kalau ada bahan aslinya. Tanpa bahan, laporan
  // terbit tanpa cuplikan — TIDAK diisi karangan.
  const withCode = sec.filter(x => x?.cuplikanKode?.kode).length;
  if (snippetCount === 0 && withCode > 0) bad.push('ada cuplikanKode padahal tidak ada potongan asli');
  if (snippetCount > 0 && withCode === 0) bad.push('tidak ada cuplikanKode padahal potongan asli tersedia');
  if (withCode > 2)                       bad.push(`cuplikanKode ${withCode}, maksimal 2`);
  if (sec.some(x => !x?.judul || !x?.isi)) bad.push('ada section tanpa judul/isi');
  const tbl = r.tabelPerbandingan;
  if (!Array.isArray(tbl) || tbl.length !== 3)
    bad.push(`tabelPerbandingan ${Array.isArray(tbl) ? tbl.length : 'bukan array'}, harus 3`);
  const hd = r.hasilDampak;
  if (!Array.isArray(hd) || hd.length !== 4)
    bad.push(`hasilDampak ${Array.isArray(hd) ? hd.length : 'bukan array'}, harus 4`);
  if (!/\n\s*\n/.test(r.penutup || '')) bad.push('penutup tanpa pemisah paragraf');
  if (bad.length) throw new Error(bad.join('; '));
  return r;
}

async function generateReport(commits, snippets, minggu, monday, friday) {
  const commitList = commits.length > 0
    ? commits.map(c => `- [${c.project}] ${c.message}`).join('\n')
    : '(tidak ada commit tercatat minggu ini)';

  const fileList = snippets.length
    ? [...new Set(snippets.map(sn => sn.path))].map(f => `- ${f}`).join('\n')
    : '(tidak ada berkas TypeScript yang terambil minggu ini)';

  const prompt = `Kamu adalah asisten yang membantu mahasiswa KP menulis laporan mingguan formal dan teknis dalam bahasa Indonesia.

## Pengetahuan Proyek
${PROJECT_KNOWLEDGE}

## Data Minggu Ke-${minggu}
- Nama: ${STUDENT.nama} | PT: ${STUDENT.pt}
- Periode: ${fmtDate(monday)} – ${fmtDate(friday)}

## Commit Git Minggu Ini (${commits.length} commits)
${commitList}

## Berkas yang Diubah (HANYA ini yang boleh disebut sebagai diubah)
${fileList}

## Potongan Kode ASLI dari commit minggu ini

${snippets.length === 0
  ? '(tidak ada potongan yang layak minggu ini — SEMUA cuplikanKode harus null)'
  : snippets.map((sn, i) =>
      `### Potongan ${i + 1}\nlistingCaption: ${sn.path}\n\`\`\`typescript\n${sn.code}\n\`\`\``
    ).join('\n\n')}

## INSTRUKSI — kembalikan HANYA JSON valid, tanpa teks lain, tanpa markdown fence

JSON schema yang WAJIB diikuti:
{
  "ringkasan": "3-4 kalimat ringkasan eksekutif dengan detail teknis spesifik",
  "latarBelakang": {
    "paragraf1": "Konteks teknis dan bisnis mengapa pekerjaan ini diperlukan (3 kalimat)",
    "paragraf2": "Kondisi sistem sebelumnya dan masalah konkret yang mendorong perubahan (3 kalimat)"
  },
  "tabelPerbandingan": [
    { "aspek": "Aspek teknis", "sebelum": "Kondisi sebelum", "sesudah": "Kondisi sesudah" }
  ],
  "sections": [
    {
      "judul": "Judul teknis pekerjaan",
      "isi": "Paragraf 1 teknis.\\n\\nParagraf 2 teknis dengan detail implementasi.",
      "cuplikanKode": {
        "judul": "Nama cuplikan kode",
        "listingCaption": "src/database/tables/instruments.ts",
        "kode": "// kode TypeScript 8-15 baris yang REALISTIS dan RELEVAN",
        "penjelasan": "2-3 kalimat menjelaskan apa yang dilakukan kode ini dan dampaknya"
      }
    }
  ],
  "arsitekturDiagram": null,
  "arsitekturDiagramCaption": null,
  "hasilDampak": ["dampak spesifik menyebut nama modul 1", "dampak 2", "dampak 3", "dampak 4"],
  "penutup": "Paragraf 1 penutup.\\n\\nParagraf 2 yang menghubungkan ke tujuan KP."
}

## ATURAN KERAS yang TIDAK BOLEH DILANGGAR:
1. sections: buat TEPAT 3 section dengan tema yang berbeda berdasarkan kelompok commit
2. cuplikanKode: pilih MAKSIMAL 2 potongan dari daftar "Potongan Kode ASLI" di atas, yaitu yang paling mewakili pekerjaan minggu ini. Kalau daftar itu kosong, SEMUA cuplikanKode harus null dan laporan tetap ditulis tanpa cuplikan
3. Field \`kode\` WAJIB berisi SALINAN PERSIS potongan yang kamu pilih — jangan mengubah satu karakter pun, jangan merapikan, jangan memendekkan, jangan menerjemahkan komentar. Kamu HANYA menulis \`judul\` dan \`penjelasan\`. DILARANG KERAS menulis kode yang tidak ada di daftar itu
3b. \`listingCaption\` WAJIB disalin persis dari baris \`listingCaption:\` potongan yang kamu pilih. Jangan mengarang path, jangan mengubahnya
4. tabelPerbandingan: TEPAT 3 baris
5. hasilDampak: TEPAT 4 bullet, sebutkan nama modul spesifik yang ada di bagian Pengetahuan Proyek
6. penutup: 2 paragraf dipisah dengan \\n\\n
7. Bahasa Indonesia formal dan teknis — jangan menyebut hash commit atau nama branch
8. Di SELURUH prosa (ringkasan, latar belakang, section, hasilDampak, penutup) kamu HANYA boleh menyebut nama berkas yang ada di daftar "Berkas yang Diubah" di bawah. Menyebut berkas lain sebagai ikut diubah adalah klaim palsu
9. Nama tabel, kolom, berkas, dan fungsi harus PERSIS seperti yang tertulis di bagian
   Pengetahuan Proyek. DILARANG menerjemahkannya ke Inggris dan dilarang mengarang nama baru.
   Kalau sebuah identifier tidak disebut di Pengetahuan Proyek, jangan sebutkan sama sekali.
   Nama tabel WAJIB diambil dari daftar di bagian "Nama Tabel" — di luar daftar itu tidak ada`;

  let lastErr;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const user = attempt === 1 ? prompt
      : prompt + '\n\nPERCOBAAN ULANG: jawaban sebelumnya melanggar schema ('
               + lastErr.message + '). Penuhi setiap ATURAN KERAS secara harfiah.';
    try {
      const report = await askJson({
        system: SYSTEM_LAPORAN, user, model: MODEL_LAPORAN, maxTokens: MAX_TOKENS,
      });
      for (const n of enforceSnippets(report, snippets)) {
        process.stderr.write(`  cuplikan: ${n}\n`);
      }
      return validateReport(report, snippets.length);
    } catch (e) {
      lastErr = e;
      process.stderr.write(`  laporan percobaan ${attempt} ditolak: ${e.message}\n`);
    }
  }
  throw new Error(`LLM gagal memenuhi schema laporan: ${lastErr.message}`);
}

// ── HTML builder ──────────────────────────────────────────────────────────────
function buildHTML(report, minggu, monday, friday, hasMermaid) {
  const today = new Date();

  const tableRows = (report.tabelPerbandingan || []).map(r => `
    <tr><td>${r.aspek}</td><td>${r.sebelum}</td><td>${r.sesudah}</td></tr>`).join('');

  let secNum = 2;
  const sectionsHTML = (report.sections || []).map(s => {
    const n = secNum++;
    const paras = s.isi.split(/\n\n+/).filter(p => p.trim()).map(p => `<p>${p.trim()}</p>`).join('');
    let code = '';
    if (s.cuplikanKode) {
      const c = s.cuplikanKode;
      code = `
      <div class="code-section">
        <p class="code-hdr"><strong>Cuplikan kode ${n - 1} &mdash; ${c.judul}</strong></p>
        <p class="code-caption">Listing ${n - 1}: ${c.listingCaption || ''}</p>
        <pre class="code-block">${hl(c.kode)}</pre>
        <p class="code-note">${c.penjelasan}</p>
      </div>`;
    }
    return `<h2>${n}&nbsp;&nbsp;${s.judul}</h2>\n${paras}\n${code}`;
  }).join('\n');

  const mermaidBlock = hasMermaid ? `
    <h2>${secNum++}&nbsp;&nbsp;Arsitektur Sistem</h2>
    <div class="mermaid-wrap"><div class="mermaid">${report.arsitekturDiagram}</div></div>
    <p class="fig-cap">Figure 1: ${report.arsitekturDiagramCaption || 'Alur sistem'}</p>` : '';

  const hasilHTML = `
    <h2>${secNum++}&nbsp;&nbsp;Hasil dan Dampak</h2>
    <ul>${(report.hasilDampak || []).map(i => `<li>${i}</li>`).join('')}</ul>`;

  const penutupParas = (report.penutup || '')
    .split(/\n\n+/).filter(p => p.trim()).map(p => `<p>${p.trim()}</p>`).join('');
  const penutupHTML = `<h2>${secNum++}&nbsp;&nbsp;Penutup</h2>\n${penutupParas}`;

  const mermaidScript = hasMermaid
    ? `<script src="https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js"></script>
       <script>mermaid.initialize({startOnLoad:true,theme:'neutral',flowchart:{htmlLabels:false}});</script>`
    : '';

  return `<!DOCTYPE html>
<html lang="id">
<head><meta charset="UTF-8">${mermaidScript}
<style>
*{margin:0;padding:0;box-sizing:border-box;}
body{font-family:'DejaVu Serif',Georgia,'Times New Roman',serif;font-size:11pt;color:#000;}

/* ── Cover (full-bleed, self-contained) ── */
.cover{
  width:21cm;height:29.7cm;
  display:flex;flex-direction:column;align-items:center;justify-content:space-between;
  padding:2cm 3cm;page-break-after:always;text-align:center;
}
.cover>*{width:100%;text-align:center;}
.cover-top h1{font-size:20pt;font-weight:bold;margin-bottom:4pt;}
.cover-top h2{font-size:14pt;font-weight:bold;margin-bottom:2pt;}
.cover-top .minggu{font-size:12pt;}
.cover-logo img{width:7cm;}
.cover-info .dosen{margin-bottom:1.2cm;}
.cover-info .dosen p{font-size:11pt;}
.cover-info table{font-size:11pt;border-collapse:collapse;margin:.4em auto 0;display:inline-table;}
.cover-info td{padding:2pt 0;vertical-align:top;}
.cover-info td:first-child{text-align:left;min-width:4.5em;white-space:nowrap;}
.cover-info td:nth-child(2){text-align:center;padding:0 .4em;}
.cover-info td:last-child{text-align:left;}
.cover-bottom p{font-size:11pt;}
.cover-bottom p:last-child{font-weight:bold;font-size:12pt;}
.cover p{text-align:center!important;text-indent:0!important;}

/* ── Content (margins handled by @page) ── */
.content{font-size:11pt;line-height:1.6;}
.content-title{text-align:center;margin-bottom:2em;}
.content-title h1{font-size:14pt;font-weight:normal;margin-bottom:.2em;}
.content-title .author{margin:.5em 0 .2em;}
.content-title .compiled{font-size:10pt;}
h2{font-size:12pt;font-weight:bold;margin-top:2em;margin-bottom:.7em;}
p{text-align:justify;text-indent:1.5em;margin-bottom:.6em;}

/* ── Comparison table ── */
.table-wrap{margin:1.2em 0 1.8em;}
table.cmp{width:100%;border-collapse:collapse;font-size:10pt;}
table.cmp th{background:#2c4a8c;color:#fff;padding:6pt 8pt;text-align:left;font-weight:bold;border:1px solid #2c4a8c;}
table.cmp td{padding:5pt 8pt;border:1px solid #ccc;vertical-align:top;line-height:1.4;text-indent:0;}
table.cmp tr:nth-child(even) td{background:#f5f7fc;}
.tbl-cap{text-align:center;font-size:10pt;font-style:italic;margin-top:6pt;}

/* ── Code ── */
.code-section{margin:1em 0 1.4em;}
p.code-hdr{text-indent:0;font-size:10.5pt;margin-bottom:.3em;}
p.code-caption{text-indent:0;font-size:9.5pt;font-style:italic;text-align:center;margin-bottom:.3em;color:#444;}
pre.code-block{
  background:#f4f4f4;border-left:3px solid #2c4a8c;
  font-family:'DejaVu Sans Mono','Courier New',monospace;font-size:9pt;
  padding:.8em 1em;white-space:pre-wrap;word-break:break-word;
  line-height:1.55;margin-bottom:.5em;border-radius:0 3px 3px 0;
}
.kw{color:#0000cd;}.cmt{color:#267f99;font-style:italic;}
p.code-note{text-indent:0;font-size:10.5pt;color:#333;margin-top:.3em;}

/* ── Mermaid ── */
.mermaid-wrap{display:flex;justify-content:center;margin:1em 0;}
.mermaid{max-width:13cm;}.mermaid svg{max-width:100%;height:auto;}
p.fig-cap{text-indent:0;text-align:center;font-size:10pt;font-style:italic;margin-bottom:1.2em;}

/* ── Lists ── */
ul{list-style:disc;padding-left:1.8em;margin:.5em 0 1em;}
ul li{margin-bottom:.4em;line-height:1.5;}

/* ── Print / @page ── */
@media print{
  @page{size:A4;margin:2.54cm;}
  @page :first{margin:0;}
  .cover{page-break-after:always;}
  pre.code-block{break-inside:avoid;}
  h2{break-after:avoid;}
}
</style></head>
<body>

<!-- Cover -->
<div class="cover">
  <div class="cover-top">
    <h1>Laporan Mingguan KP</h1>
    <h2>${STUDENT.pt.toUpperCase()}</h2>
    <div class="minggu">Minggu ${minggu}</div>
  </div>
  <div class="cover-logo"><img src="data:image/png;base64,${LOGO_B64}" alt="PENS"></div>
  <div class="cover-info">
    <div class="dosen"><p>Dosen Pembimbing:</p><p>${STUDENT.dosen}</p></div>
    <p style="margin-bottom:.5em;">Dikerjakan oleh</p>
    <table>
      <tr><td>Nama</td><td>:</td><td>${STUDENT.nama}</td></tr>
      <tr><td>NRP</td><td>:</td><td>${STUDENT.nrp}</td></tr>
      <tr><td>Kelas</td><td>:</td><td>${STUDENT.kelas}</td></tr>
    </table>
  </div>
  <div class="cover-bottom">
    <p>D4 TEKNIK INFORMATIKA</p>
    <p>POLITEKNIK ELEKTRONIKA NEGERI SURABAYA</p>
  </div>
</div>

<!-- Content -->
<div class="content">
  <div class="content-title">
    <h1>Laporan Mingguan Kerja Praktek</h1>
    <h1>${fmtDate(monday)} &ndash; ${fmtDate(friday)}</h1>
    <div class="author">${STUDENT.nama}</div>
    <div class="compiled">Disusun pada ${fmtDate(today)}</div>
  </div>

  <h2>Ringkasan</h2>
  <p>${report.ringkasan}</p>

  <h2>1&nbsp;&nbsp;Latar Belakang Teknis</h2>
  <p>${report.latarBelakang.paragraf1}</p>
  <p>${report.latarBelakang.paragraf2}</p>

  <div class="table-wrap">
    <table class="cmp">
      <thead><tr>
        <th width="22%">Aspek</th>
        <th width="39%">Sebelum Perbaikan</th>
        <th width="39%">Setelah Perbaikan</th>
      </tr></thead>
      <tbody>${tableRows}</tbody>
    </table>
    <p class="tbl-cap">Tabel 1: Perbandingan kondisi sebelum dan sesudah penyempurnaan</p>
  </div>

  ${sectionsHTML}
  ${mermaidBlock}
  ${hasilHTML}
  ${penutupHTML}
</div>
</body></html>`;
}

// ── PDF ───────────────────────────────────────────────────────────────────────
async function generatePDF(html, minggu, hasMermaid) {
  const browser = await chromium.launch({
    executablePath: CHROMIUM,
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });
  const page = await browser.newPage();
  await page.setContent(html, { waitUntil: hasMermaid ? 'networkidle' : 'domcontentloaded' });

  if (hasMermaid) {
    await page.waitForFunction(
      () => document.querySelectorAll('.mermaid svg').length > 0,
      { timeout: 10000 }
    ).catch(() => {});
    await page.waitForTimeout(500);
  }

  const filename = `${STUDENT.nrp}_${STUDENT.nama}_KP ${minggu}.pdf`;
  const outPath  = path.join(DIR, filename);
  await page.pdf({
    path: outPath, format: 'A4', printBackground: true,
    margin: { top: '0', right: '0', bottom: '0', left: '0' },
  });
  await browser.close();
  return outPath;
}

// ── Main ──────────────────────────────────────────────────────────────────────
async function main() {
  let currentStep = 'Init';
  try {
    currentStep = 'Hitung minggu';
    const minggu = getMinggu();
    const { monday, friday } = getWeekBounds();
    process.stderr.write(`Laporan minggu ${minggu}: ${fmtDate(monday)} – ${fmtDate(friday)}\n`);

    currentStep = 'Ambil commit GitHub';
    const commits = getWeekCommits();
    process.stderr.write(`Commits: ${commits.length}\n`);

    currentStep = 'Ambil potongan kode asli';
    const snippets = collectSnippets(commits.map(c => c.sha).filter(Boolean));
    process.stderr.write(`Potongan kode asli: ${snippets.length}\n`);

    currentStep = 'Generate laporan (Sumopod)';
    process.stderr.write(`Memanggil ${MODEL_LAPORAN}...\n`);
    const report   = await generateReport(commits, snippets, minggu, monday, friday);
    const hasMermaid = !!(report.arsitekturDiagram &&
      typeof report.arsitekturDiagram === 'string' &&
      report.arsitekturDiagram.trim().length > 15);
    process.stderr.write(`Sections: ${(report.sections||[]).length} | Code snippets: ${(report.sections||[]).filter(s=>s.cuplikanKode).length} | Mermaid: ${hasMermaid}\n`);

    currentStep = 'Build HTML';
    const html = buildHTML(report, minggu, monday, friday, hasMermaid);

    currentStep = 'Generate PDF (Chromium)';
    const pdfPath = await generatePDF(html, minggu, hasMermaid);

    process.stdout.write(pdfPath);
    if (process.argv.includes('--dry-run')) {
      process.stderr.write('\nDRY RUN — PDF dirender, tidak dikirim ke Telegram\n');
      return;
    }
    // Mode timer mingguan: PDF TIDAK dikirim otomatis. Model pernah merujuk
    // nomor migration yang salah dan menyebut berkas yang tidak tersentuh,
    // jadi dokumen yang dinilai pembimbing harus dibaca manusia dulu.
    // Yang dikirim cuma kabar bahwa berkasnya siap.
    if (process.argv.includes('--notify-only')) {
      currentStep = 'Notifikasi teks';
      const { sendMessage } = require('./telegram');
      await sendMessage(`\u{1F4DD} <b>Laporan minggu ke-${minggu} siap</b>\n`
        + `Periode ${fmtDate(monday)} \u2013 ${fmtDate(friday)}\n\n`
        + `<code>${pdfPath}</code>\n\n`
        + `Belum dikirim ke mana pun. Baca dulu, baru kumpulkan.`);
      process.stderr.write('\nNOTIFY ONLY — PDF dirender, hanya kabar teks yang dikirim\n');
      return;
    }
    currentStep = 'Send to Telegram';
    await sendDocument(pdfPath, `\u{1F4C4} Laporan Mingguan KP \u2014 Minggu ${minggu}`);
  } catch (err) {
    process.stderr.write(`generate-laporan GAGAL at [${currentStep}]: ${err.message}\n`);
    await sendAlert('generate-laporan', currentStep, err.message, {
      detail: err.stack ? err.stack.split('\n').slice(0, 3).join(' | ') : undefined,
    }).catch(() => {});
    process.exit(1);
  }
}

function selfTest() {
  const assert = require('assert');

  // Tanggal sipil: 10 Agustus 2026 adalah hari Senin.
  assert.strictEqual(ymd(mondayOf(civil('2026-08-10'))), '2026-08-10');
  assert.strictEqual(ymd(mondayOf(civil('2026-08-14'))), '2026-08-10', 'Jumat -> Senin yang sama');
  assert.strictEqual(ymd(mondayOf(civil('2026-08-16'))), '2026-08-10', 'Minggu masih minggu itu');
  assert.strictEqual(ymd(addDays(mondayOf(civil('2026-08-12')), 4)), '2026-08-14');

  const ok = {
    ringkasan: 'x',
    latarBelakang: { paragraf1: 'a', paragraf2: 'b' },
    tabelPerbandingan: [1, 2, 3].map(i => ({ aspek: `a${i}`, sebelum: 's', sesudah: 't' })),
    sections: [1, 2, 3].map(i => ({
      judul: `j${i}`, isi: 'p',
      cuplikanKode: i === 3 ? null : { judul: 'k', kode: 'const a = 1', penjelasan: 'p' },
    })),
    hasilDampak: ['a', 'b', 'c', 'd'],
    penutup: 'satu\n\ndua',
  };
  assert.strictEqual(validateReport(ok, 2), ok);

  const drop = k => { const c = JSON.parse(JSON.stringify(ok)); k(c); return c; };
  assert.throws(() => validateReport(drop(c => c.sections.pop()), 2), /sections 2/);
  assert.throws(() => validateReport(drop(c => c.tabelPerbandingan.pop()), 2), /tabelPerbandingan 2/);
  assert.throws(() => validateReport(drop(c => c.hasilDampak.pop()), 2), /hasilDampak 3/);
  assert.throws(() => validateReport(drop(c => { c.penutup = 'satu paragraf saja'; }), 2),
                /penutup tanpa pemisah/);

  // Tanpa bahan asli, laporan WAJIB terbit tanpa cuplikan — bukan diisi karangan.
  assert.throws(() => validateReport(ok, 0), /padahal tidak ada potongan asli/);
  const tanpaKode = drop(c => c.sections.forEach(x => { x.cuplikanKode = null; }));
  assert.strictEqual(validateReport(tanpaKode, 0), tanpaKode);
  assert.throws(() => validateReport(tanpaKode, 3), /tidak ada cuplikanKode padahal/);
  const tigaKode = drop(c => { c.sections[2].cuplikanKode = { judul: 'k', kode: 'x', penjelasan: 'p' }; });
  assert.throws(() => validateReport(tigaKode, 3), /maksimal 2/);

  // enforceSnippets: kode diubah -> ditimpa; caption karangan -> cuplikan dibuang.
  const asli = [{ path: 'src/a.ts', sha: 'abcdef1234', code: 'const a = 1\nconst b = 2' }];
  const r1 = { sections: [{ cuplikanKode: { listingCaption: 'src/a.ts', kode: 'const a = 999' } }] };
  const n1 = enforceSnippets(r1, asli);
  assert.strictEqual(r1.sections[0].cuplikanKode.kode, asli[0].code, 'kode ditimpa dengan aslinya');
  assert.strictEqual(r1.sections[0].cuplikanKode.listingCaption, 'src/a.ts @ abcdef1');
  assert.ok(n1.some(x => /diubah model/.test(x)));

  const r2 = { sections: [{ cuplikanKode: { listingCaption: 'src/payment.service.ts', kode: 'x' } }] };
  const n2 = enforceSnippets(r2, asli);
  assert.strictEqual(r2.sections[0].cuplikanKode, null, 'caption karangan -> cuplikan dibuang');
  assert.ok(n2.some(x => /bukan path yang diberikan/.test(x)));

  // Indentasi berbeda bukan alasan menimpa; isi berbeda iya.
  const r3 = { sections: [{ cuplikanKode: { listingCaption: 'src/a.ts', kode: '  const a = 1\n\n  const b = 2' } }] };
  const n3 = enforceSnippets(r3, asli);
  assert.ok(!n3.some(x => /diubah model/.test(x)), 'whitespace saja tidak dianggap diubah');
  console.log('self-test OK');
}

if (process.argv.includes('--self-test')) selfTest();
else main();
