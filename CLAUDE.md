# CLAUDE.md — online-mis-automation

## What this project is

Automation for PENS KP (Kerja Praktik) at online.mis.pens.ac.id.

- **Daily Mon-Fri 19:00**: submit logbook via Playwright (`submit-logbook.js`)
- **Friday**: generate laporan mingguan PDF → send to Telegram (`generate-laporan.js`)
- **All results**: notified via Telegram bot `@monitoring_aldi23_bot`

---

## Server Access

All scripts run on server **192.168.31.221**. Access via SSH MCP (`.mcp.json` in this dir).

- Read/exec: `mcp__ssh-mcp__exec`
- Sudo ops: `mcp__ssh-mcp__sudo-exec`
- Scripts dir: `~/dev/online-mis-automation/`

---

## Common Tasks

### Test logbook submission

```bash
node ~/dev/online-mis-automation/submit-logbook.js
# stdout: "success: minggu N" | "already submitted" | "error: ..."
# stderr: step-by-step progress
# Screenshot saved: logbook-YYYY-MM-DD.png (or logbook-error-*.png on failure)
# Telegram: notified on all 3 outcomes
```

### Generate laporan (current week)

```bash
node ~/dev/online-mis-automation/generate-laporan.js
# stdout: absolute path to generated PDF
# stderr: minggu N, commits count, sections count, code snippets count
# Telegram: PDF sent automatically after generation
```

### Generate laporan (specific week override)

```bash
MINGGU_OVERRIDE=20 node ~/dev/online-mis-automation/generate-laporan.js
# Generates for week 20 (Apr 27 – May 1) regardless of current date
# Safe: cron never sets MINGGU_OVERRIDE, so automation unaffected
```

### Check cron run logs

```bash
ls -lt ~/.openclaw/cron/runs/ | head -5
cat ~/.openclaw/cron/runs/<id>.jsonl | python3 -c "import sys,json; [print(json.dumps(json.loads(l),indent=2)) for l in sys.stdin]"
```

### Check gateway + OpenClaw status

```bash
~/.nvm/versions/node/v22.20.0/bin/openclaw status
systemctl --user status openclaw-gateway
```

### Restart gateway (after openclaw npm update)

```bash
systemctl --user restart openclaw-gateway
```

### Verify PENS network route

```bash
ip route show | grep 202.9.85.72   # must exist
curl -o /dev/null -w "%{http_code}" https://online.mis.pens.ac.id/   # must return 200
```

---

## Key File Paths (server)

| Path | Purpose |
|------|---------|
| `~/dev/online-mis-automation/submit-logbook.js` | Playwright logbook submission |
| `~/dev/online-mis-automation/.last-submitted` | Idempotency state — stores last submission date (YYYY-MM-DD WIB); prevents duplicate entries when script retried |
| `~/dev/online-mis-automation/generate-laporan.js` | Weekly report PDF generator |
| `~/dev/online-mis-automation/generate-kegiatan.js` | Daily kegiatan text via Claude CLI |
| `~/dev/online-mis-automation/telegram.js` | Telegram notification helper |
| `~/dev/online-mis-automation/project-knowledge.md` | CCR project context for Claude |
| `~/.openclaw/openclaw.json` | OpenClaw config |
| `~/.openclaw/.env` | Env vars (OPENAI_API_KEY unused but present) |
| `~/.claude/.credentials.json` | Claude Code + Claude CLI auth |
| `~/.openclaw/cron/runs/` | Cron run logs |
| `/etc/systemd/system/pens-route.service` | WireGuard bypass route |
| `/home/mrrizaldi/.cache/ms-playwright/chromium_headless_shell-1217/.../chrome-headless-shell` | Chromium binary |

---

## LLM Usage

**All LLM calls now use Claude CLI — GPT/OpenAI fully removed.**

| Script | LLM | Purpose |
|--------|-----|---------|
| `generate-laporan.js` | `claude-sonnet-4-6` via CLI | Generate rich multi-section report JSON |
| `generate-kegiatan.js` | `claude-sonnet-4-6` via CLI | Generate daily kegiatan text from commits |
| `submit-logbook.js` | None | Pure Playwright automation |

Claude CLI invocation pattern:
```javascript
const { spawnSync } = require('child_process');
const bin = `${process.env.HOME}/.nvm/versions/node/v22.20.0/bin/claude`;
const res = spawnSync(bin, [
  '--print', '--model', 'claude-sonnet-4-6',
  '--output-format', 'json', '--no-session-persistence',
  prompt,
], { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024, timeout: 180000 });
const envelope = JSON.parse(res.stdout); // envelope.result = Claude's response text
```

---

## Telegram Notifications

Bot: `@monitoring_aldi23_bot` (token in `telegram.js`)
Chat ID: `1172022947` (Raf Rzld / @rzldraf23)

| Event | Message |
|-------|---------|
| Logbook success | ✅ Logbook minggu N berhasil dikumpulkan! |
| Logbook already submitted | ℹ️ Logbook minggu N sudah dikumpulkan sebelumnya. |
| Logbook error | ❌ Logbook error: ... |
| Laporan generated | 📄 PDF sent as document |

Helper: `telegram.js` exports `sendMessage(text)` and `sendDocument(filePath, caption)`.

---

## Laporan Format (generate-laporan.js)

Rich multi-section PDF generated via Claude + Playwright:
- **Cover** (full-bleed A4, page 1)
- **Ringkasan** — 3-4 kalimat eksekutif
- **1. Latar Belakang Teknis** — 2 paragraf + **Tabel perbandingan** sebelum/sesudah
- **2-4. Technical sections** — masing-masing dengan **code snippet TypeScript** (2 dari 3 section wajib ada)
- **Hasil dan Dampak** — 4 bullet konkret menyebut nama modul
- **Penutup** — 2 paragraf
- **Margin**: 2.54cm semua sisi via CSS `@page` (cover pakai `@page :first { margin: 0 }`)
- **Mermaid diagram**: opsional, dimuat via CDN jika Claude generate `arsitekturDiagram`

---

## Week Calculation

```javascript
const KP_START = new Date('2025-12-15T00:00:00+07:00'); // WIB midnight — WAJIB pakai +07:00
// Formula: Math.floor(diff_weeks) + 1 — BUKAN Math.ceil (salah 1 minggu di batas tepat)
const minggu = Math.min(Math.floor((monday - KP_START) / (7 * 86400000)) + 1, 24);
```

`MINGGU_OVERRIDE=N` env var overrides both `getMinggu()` and `getWeekBounds()` di semua script.

---

## Project Knowledge (CCR)

`project-knowledge.md` berisi konteks proyek CCR (GCBC Catalyc Capital Repository):
- Tech stack, modul, domain terminology, window status lifecycle
- Di-load di `generate-laporan.js` dan di-inject ke Claude prompt
- Update file ini jika ada perubahan besar di proyek CCR

---

## Gotchas

1. **`browser.noSandbox`** must be at `browser` level, NOT inside `browser.profiles.<name>`
2. **After `npm install -g openclaw`**, always restart gateway or agent will fail with stale module error
3. **CAS login check**: use `waitForURL('**/online.mis.pens.ac.id/**')` — the `service=` param contains the MIS domain, causing false positive on URL string match
4. **Submit button** is `input[name="Button"]` type=button (JS-driven) — handle dialog + `waitForNavigation` with `.catch(() => null)`
5. **`generate-kegiatan.js` output** may have dotenv noise lines starting with `◇` — filter them before passing to form
10. **`mEntry_Logbook_KP1.php` is a multi-entry form** — it never shows "already submitted" text, so the body-text check is unreliable. A local `.last-submitted` state file (written on success, read on startup) prevents duplicate entries when the OpenClaw agent retries the script.
6. **Claude CLI `--bare` mode** requires `ANTHROPIC_API_KEY` — do NOT use `--bare`, use regular mode which reads `~/.claude/.credentials.json`
7. **Claude CLI timeout**: `generate-laporan.js` uses 180s timeout (Claude takes ~30-60s for rich report)
8. **WireGuard VPN blocks PENS** — `pens-route.service` must be running; verify with `ip route show | grep 202.9.85.72`
9. **KP_START timezone**: must use `new Date('2025-12-15T00:00:00+07:00')` — plain `new Date('2025-12-15')` is UTC midnight, causes off-by-1-week bug at exact week boundaries

---

## OpenClaw Model

`claude-cli/claude-sonnet-4-6` — uses `~/.claude/.credentials.json`, NOT an API key.

If credentials expire:

```bash
scp ~/.claude/.credentials.json server:~/.claude/.credentials.json
```

---

## Network

Server `wg0` VPN routes all traffic via VPS 129.212.229.83.
PENS MIS (202.9.85.72) blocks that VPS IP.
`pens-route.service` (systemd, enabled) adds bypass route via `192.168.31.1 dev enp3s0`.
