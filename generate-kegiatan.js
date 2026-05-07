#!/usr/bin/env node
/**
 * generate-kegiatan.js — Fetch today's GitLab commits → kegiatan text via Claude CLI
 * Output: plain text to stdout
 */
const https = require('https');
const { spawnSync } = require('child_process');
const cfg = require('./config');

const GITLAB_URL   = cfg.GITLAB_URL;
const GITLAB_TOKEN = cfg.GITLAB_TOKEN;
const FALLBACK = 'Melaksanakan kegiatan Kerja Praktik sesuai dengan arahan pembimbing lapangan, termasuk mengikuti standar dan prosedur yang berlaku di perusahaan.';

function fetchJSON(url, headers = {}) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers }, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); }
        catch (e) { reject(new Error('JSON parse failed: ' + data.slice(0, 100))); }
      });
      res.on('error', reject);
    }).on('error', reject);
  });
}

function getTodayString() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
}

async function getTodayCommits() {
  if (!GITLAB_URL || !GITLAB_TOKEN) return [];

  const today = getTodayString();
  const events = await fetchJSON(
    `${GITLAB_URL}/api/v4/events?action=pushed&per_page=100&page=1`,
    { 'PRIVATE-TOKEN': GITLAB_TOKEN }
  );
  if (!Array.isArray(events)) return [];

  const todayEvents = events.filter(e => {
    const eventDate = new Date(e.created_at)
      .toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
    return eventDate === today;
  });
  if (todayEvents.length === 0) return [];

  const seen = new Set();
  const commits = [];
  const projectCache = {};

  for (const event of todayEvents) {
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

function generateKegiatan(commits) {
  const commitList = commits.map(c => `- [${c.project}] ${c.message}`).join('\n');

  const prompt = `Kamu membantu mahasiswa KP menulis laporan kegiatan harian untuk logbook.

Commit Git hari ini:
${commitList}

Tulis 3-4 kalimat kegiatan harian dalam bahasa Indonesia formal.
Aturan:
- Jelaskan pekerjaan berdasarkan commit (terjemahkan ke bahasa manusia, jangan tulis commit message mentah)
- Gunakan kata kerja aktif (mengembangkan, memperbaiki, mengimplementasikan, dll)
- Tidak perlu menyebut nama cabang/branch atau nama project
- Output langsung paragraf kegiatan, tanpa kalimat pembuka`;

  const res = spawnSync(cfg.CLAUDE_BIN, [
    '--print', '--model', 'claude-sonnet-4-6',
    '--output-format', 'json', '--no-session-persistence',
    prompt,
  ], { encoding: 'utf8', maxBuffer: 5 * 1024 * 1024, timeout: 60000 });

  if (res.status !== 0) throw new Error(res.stderr || 'Claude CLI failed');
  const envelope = JSON.parse(res.stdout);
  if (envelope.is_error) throw new Error(envelope.result || 'Claude error');
  return envelope.result.trim();
}

async function main() {
  try {
    const commits = await getTodayCommits();
    if (commits.length === 0) {
      process.stdout.write(FALLBACK);
      return;
    }
    const kegiatan = generateKegiatan(commits);
    process.stdout.write(kegiatan);
  } catch (err) {
    process.stderr.write('generate-kegiatan error: ' + err.message + '\n');
    process.stdout.write(FALLBACK);
  }
}

main();
