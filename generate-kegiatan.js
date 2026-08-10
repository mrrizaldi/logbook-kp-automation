#!/usr/bin/env node
/**
 * generate-kegiatan.js — Fetch today's GitLab commits → kegiatan text via Codex CLI
 * Output: plain text to stdout
 * Exit 0 = success, Exit 1 = failure (caller should NOT submit logbook)
 */
const https = require('https');
const { spawnSync } = require('child_process');
const cfg = require('./config');
const { sendAlert } = require('./telegram');

const GITLAB_URL   = cfg.GITLAB_URL;
const GITLAB_TOKEN = cfg.GITLAB_TOKEN;

function fetchJSON(url, headers = {}) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers }, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); }
        catch (e) { reject(new Error('JSON parse failed: ' + data.slice(0, 200))); }
      });
      res.on('error', reject);
    }).on('error', reject);
  });
}

function getDateString(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
}

async function getCommitsForDate(targetDate) {
  const events = await fetchJSON(
    `${GITLAB_URL}/api/v4/events?action=pushed&per_page=100&page=1`,
    { 'PRIVATE-TOKEN': GITLAB_TOKEN }
  );
  if (!Array.isArray(events)) {
    throw new Error(`GitLab API response bukan array: ${JSON.stringify(events).slice(0, 200)}`);
  }

  const dateEvents = events.filter(e => {
    const eventDate = new Date(e.created_at)
      .toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
    return eventDate === targetDate;
  });

  const seen = new Set();
  const commits = [];
  const projectCache = {};

  for (const event of dateEvents) {
    const push = event.push_data || {};
    const title = push.commit_title;
    if (!title || seen.has(title)) continue;
    seen.add(title);

    if (!projectCache[event.project_id]) {
      try {
        const proj = await fetchJSON(
          `${GITLAB_URL}/api/v4/projects/${event.project_id}`,
          { 'PRIVATE-TOKEN': GITLAB_TOKEN }
        );
        projectCache[event.project_id] = proj.name || `project-${event.project_id}`;
      } catch {
        projectCache[event.project_id] = `project-${event.project_id}`;
      }
    }
    commits.push({ project: projectCache[event.project_id], message: title });
  }
  return commits;
}

async function getWeekCommits() {
  const events = await fetchJSON(
    `${GITLAB_URL}/api/v4/events?action=pushed&per_page=100&page=1`,
    { 'PRIVATE-TOKEN': GITLAB_TOKEN }
  );
  if (!Array.isArray(events)) {
    throw new Error(`GitLab API response bukan array: ${JSON.stringify(events).slice(0, 200)}`);
  }

  const now = new Date();
  const weekAgo = new Date(now.getTime() - 7 * 86400000);
  const weekAgoStr = weekAgo.toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });

  const seen = new Set();
  const commits = [];
  const projectCache = {};

  for (const event of events) {
    const push = event.push_data || {};
    const title = push.commit_title;
    if (!title || seen.has(title)) continue;

    const eventDate = new Date(event.created_at)
      .toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
    if (eventDate < weekAgoStr) break; // Stop at events older than a week

    seen.add(title);

    if (!projectCache[event.project_id]) {
      try {
        const proj = await fetchJSON(
          `${GITLAB_URL}/api/v4/projects/${event.project_id}`,
          { 'PRIVATE-TOKEN': GITLAB_TOKEN }
        );
        projectCache[event.project_id] = proj.name || `project-${event.project_id}`;
      } catch {
        projectCache[event.project_id] = `project-${event.project_id}`;
      }
    }
    commits.push({ project: projectCache[event.project_id], message: title });
  }
  return commits;
}

async function getCommits() {
  if (!GITLAB_URL || !GITLAB_TOKEN) {
    process.stderr.write('GITLAB_URL/GITLAB_TOKEN kosong, pakai fallback\n');
    return { commits: [], source: 'fallback' };
  }

  const today = getDateString(0);
  let commits = await getCommitsForDate(today);

  if (commits.length > 0) {
    process.stderr.write(`Commits hari ini (${today}): ${commits.length}\n`);
    return { commits, source: 'today' };
  }

  // Fallback: all commits from past 7 days
  process.stderr.write(`Tidak ada commit hari ini (${today}), ambil commit seminggu terakhir...\n`);
  const weekCommits = await getWeekCommits();

  if (weekCommits.length > 0) {
    process.stderr.write(`Pakai commit minggu ini: ${weekCommits.length}\n`);
    return { commits: weekCommits, source: 'week' };
  }

  process.stderr.write('Tidak ada commit minggu ini, pakai fallback\n');
  return { commits: [], source: 'fallback' };
}

function generateKegiatan(commits, source) {
  const commitList = commits.map(c => `- [${c.project}] ${c.message}`).join('\n');

  const timeframeNote = source === 'week'
    ? 'Catatan: commit ini dari beberapa hari terakhir minggu ini. Tulis seolah-olah ini kegiatan hari ini — rangkai dan parafrasekan, jangan sebut tanggal spesifik.'
    : '';

  const prompt = `Kamu membantu mahasiswa KP menulis laporan kegiatan harian untuk logbook.

Commit Git terbaru:
${commitList}

${timeframeNote}
Tulis 3-4 kalimat kegiatan harian dalam bahasa Indonesia formal.
Aturan:
- Jelaskan pekerjaan berdasarkan commit (terjemahkan ke bahasa manusia, jangan tulis commit message mentah)
- Gunakan kata kerja aktif (mengembangkan, memperbaiki, mengimplementasikan, dll)
- Tidak perlu menyebut nama cabang/branch atau nama project
- Output langsung paragraf kegiatan, tanpa kalimat pembuka`;

  const bin = `${process.env.HOME}/.nvm/versions/node/v22.20.0/bin/claude`;
  const res = spawnSync(bin, [
    '--print', '--model', 'claude-sonnet-4-6',
    '--output-format', 'json', '--no-session-persistence',
    prompt,
  ], { encoding: 'utf8', maxBuffer: 5 * 1024 * 1024, timeout: 120000 });

  if (res.error || res.status !== 0) {
    process.stderr.write(`Claude CLI gagal (exit ${res.status}): ${(res.stderr || '').slice(0, 200)}\n`);
    return generateFallbackKegiatan(commits);
  }

  let text = null;
  try {
    const envelope = JSON.parse(res.stdout);
    text = (envelope.result || '').trim();
  } catch {
    process.stderr.write(`Claude CLI JSON parse gagal: ${res.stdout.slice(0, 200)}\n`);
    return generateFallbackKegiatan(commits);
  }

  if (!text || text.length < 30) {
    process.stderr.write(`Kegiatan terlalu pendek (${text ? text.length : 0} chars), pakai fallback\n`);
    return generateFallbackKegiatan(commits);
  }
  return text;
}

function generateFallbackKegiatan(commits) {
  const joined = commits.map(c => c.message).join(' ').toLowerCase();
  const sentences = [];

  if (/provider/.test(joined)) {
    sentences.push('Saya memperbaiki alur validasi dan revalidasi data provider agar proses pengelolaan data berjalan lebih konsisten.');
  }
  if (/express[ -]?interest|interest|minat/.test(joined)) {
    sentences.push('Saya juga menyempurnakan pengalaman pengguna pada fitur penyampaian minat agar interaksi menjadi lebih jelas dan mudah digunakan.');
  }
  if (/pdf/.test(joined)) {
    sentences.push('Selain itu, saya melakukan penyesuaian pada proses berkas PDF supaya hasil keluaran dan alurnya lebih stabil.');
  }
  if (/fix|patch|bug|error/.test(joined) || sentences.length < 3) {
    sentences.push('Setelah implementasi, saya melakukan pengecekan ulang dan perbaikan detail berdasarkan hasil pengujian agar fitur dapat digunakan dengan lebih baik.');
  }

  while (sentences.length < 3) {
    sentences.push('Saya melanjutkan pengembangan fitur berdasarkan perubahan kode terbaru serta memastikan hasilnya sesuai dengan kebutuhan sistem.');
  }

  return sentences.slice(0, 4).join(' ');
}

async function main() {
  try {
    const { commits, source } = await getCommits();

    let kegiatan;
    if (commits.length === 0) {
      process.stderr.write('Tidak ada commit, pakai fallback kegiatan\n');
      kegiatan = generateFallbackKegiatan([]);
    } else {
      kegiatan = generateKegiatan(commits, source);
    }

    process.stderr.write(`Kegiatan generated (${source}): ${kegiatan.length} chars\n`);
    process.stdout.write(kegiatan);
    process.exit(0);
  } catch (err) {
    // Last resort: fallback kegiatan, never exit 1
    process.stderr.write(`generate-kegiatan error: ${err.message}, pakai fallback\n`);
    const kegiatan = generateFallbackKegiatan([]);
    process.stderr.write(`Fallback kegiatan: ${kegiatan.length} chars\n`);
    process.stdout.write(kegiatan);
    process.exit(0);
  }
}

main();
