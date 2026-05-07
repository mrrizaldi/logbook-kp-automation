# logbook-kp-automation

Automation for PENS KP (Kerja Praktik) daily logbook submission and weekly laporan PDF generation at [online.mis.pens.ac.id](https://online.mis.pens.ac.id).

## What it does

| Schedule | Task |
|----------|------|
| Mon–Fri 19:00 WIB (auto) | Submit logbook to MIS portal via Playwright |
| Friday 19:00 WIB (auto) | Generate laporan mingguan PDF → send to Telegram |
| Any time (manual) | `MINGGU_OVERRIDE=N node generate-laporan.js` |

All results are notified via Telegram bot.

---

## Prerequisites

| Tool | Min version | Notes |
|------|-------------|-------|
| Node.js | v18+ | Recommended: v22 via [nvm](https://github.com/nvm-sh/nvm) |
| Claude CLI | latest | `npm install -g @anthropic-ai/claude-code` — log in once via `claude` |
| Playwright Chromium | auto | Installed by `setup.sh` or `npx playwright install chromium` |
| Telegram bot | — | Create via [@BotFather](https://t.me/BotFather), add to your chat |

---

## Quick start

```bash
git clone https://github.com/mrrizaldi/logbook-kp-automation.git
cd logbook-kp-automation
npm install
bash setup.sh   # interactive config wizard
```

`setup.sh` will:
1. Check Node.js + install Claude CLI if missing
2. `npm install` + install Playwright Chromium
3. Prompt for all credentials and write `.env`
4. Copy `project-knowledge.example.md` → `project-knowledge.md`
5. Explain how to authenticate Claude CLI

---

## Manual configuration

```bash
cp .env.example .env
# Edit .env — fill in all required values (see table below)
cp project-knowledge.example.md project-knowledge.md
# Edit project-knowledge.md — describe your KP project (used by AI for report content)
```

### All config values

| Variable | Required | Description |
|----------|----------|-------------|
| `PENS_USERNAME` | ✅ | Your PENS email (e.g. `rafi23@it.student.pens.ac.id`) |
| `PENS_PASSWORD` | ✅ | Your PENS/CAS password |
| `STUDENT_NAMA` | ✅ | Full name (printed on laporan cover) |
| `STUDENT_NRP` | ✅ | NRP number |
| `STUDENT_KELAS` | — | Class string, default `3 D4 IT A` |
| `STUDENT_PT` | ✅ | Company name where you do KP |
| `STUDENT_DOSEN` | ✅ | Supervisor / dosen pembimbing full name |
| `KP_START` | ✅ | First Monday of KP, format `YYYY-MM-DD` |
| `KP_SEMESTER` | — | Semester number, default `2` |
| `TAHUN` | — | Academic year, default `2025` |
| `MATAKULIAH_ID` | — | ID from logbook dropdown, default `204693` |
| `GITLAB_URL` | — | GitLab base URL (leave blank to skip commit-based content) |
| `GITLAB_TOKEN` | — | GitLab personal access token (scope: `read_api`) |
| `TELEGRAM_TOKEN` | ✅ | Bot token from @BotFather |
| `TELEGRAM_CHAT_ID` | ✅ | Your Telegram chat/user ID (get from [@userinfobot](https://t.me/userinfobot)) |
| `CHROMIUM_PATH` | — | Override Chromium binary path (auto-detected if unset) |
| `CLAUDE_BIN` | — | Override Claude CLI path (default: `~/.nvm/.../bin/claude`) |

---

## Usage

### Manual logbook submission

```bash
node submit-logbook.js
# stdout: "success: minggu N" | "already submitted" | "error: ..."
# Screenshot saved: logbook-YYYY-MM-DD.png
# Telegram notified on all outcomes
```

### Generate laporan (this week)

```bash
node generate-laporan.js
# stdout: absolute path to generated PDF
# Telegram: PDF sent automatically
```

### Generate laporan for a specific week

```bash
MINGGU_OVERRIDE=20 node generate-laporan.js
# Generates for week 20 regardless of current date
# Safe: never set MINGGU_OVERRIDE in cron — automation uses auto-calculated week
```

### Generate daily kegiatan text only

```bash
node generate-kegiatan.js
# Fetches today's GitLab commits → Claude generates kegiatan text → stdout
```

---

## Cron automation

### Option A: System cron (crontab)

```bash
crontab -e
```

Add these lines (adjust path and timezone):

```cron
# Logbook: Mon–Fri at 19:00 WIB (= 12:00 UTC)
0 12 * * 1-5 cd /path/to/logbook-kp-automation && node submit-logbook.js >> ~/.kp-automation.log 2>&1

# Laporan: Friday at 19:00 WIB (= 12:00 UTC)
0 12 * * 5   cd /path/to/logbook-kp-automation && node generate-laporan.js >> ~/.kp-automation.log 2>&1
```

### Option B: OpenClaw (advanced)

If you use [OpenClaw](https://openclaw.dev), configure cron via `~/.openclaw/openclaw.json`.

---

## How the laporan is generated

```
GitLab commits (this week)
        ↓
  Claude CLI (claude-sonnet-4-6)
  + project-knowledge.md context
        ↓
  Structured JSON:
    • ringkasan (executive summary)
    • latar belakang + comparison table
    • 3 technical sections + TypeScript code snippets
    • optional Mermaid architecture diagram
    • hasil & dampak (4 bullets)
    • penutup
        ↓
  Playwright renders HTML → A4 PDF (2.54cm margins)
        ↓
  Telegram: PDF sent as document
```

**Without GitLab config**: Claude generates a generic but still structured report
using only the project knowledge context.

---

## Project knowledge

`project-knowledge.md` describes your KP project to Claude — the richer it is,
the more accurate and detailed your laporan will be.

```bash
# Start from the template:
cp project-knowledge.example.md project-knowledge.md
# Then edit it with your project's tech stack, modules, domain terms, etc.
```

This file is gitignored since it may contain company-specific information.
Update it whenever your project changes significantly.

---

## File structure

```
logbook-kp-automation/
├── config.js                   ← reads .env, exports all config
├── submit-logbook.js           ← Playwright logbook submission
├── generate-laporan.js         ← weekly PDF report generator
├── generate-kegiatan.js        ← daily kegiatan text from commits
├── telegram.js                 ← Telegram notification helper
├── setup.sh                    ← interactive setup wizard
├── .env.example                ← config template (copy → .env)
├── project-knowledge.example.md ← project context template
├── pens-logo.png               ← PENS logo for laporan cover
└── package.json
```

---

## Notifications

| Event | Telegram message |
|-------|-----------------|
| Logbook submitted | ✅ Logbook minggu N berhasil dikumpulkan! |
| Already submitted | ℹ️ Logbook minggu N sudah dikumpulkan sebelumnya. |
| Submission error | ❌ Logbook error: \<reason\> |
| Laporan generated | 📄 PDF sent as document |

---

## Troubleshooting

**Week number is wrong**  
Check `KP_START` in `.env` — must be the first Monday of your KP period in `YYYY-MM-DD` format.
The week formula: `Math.floor((thisMonday - KP_START) / 7days) + 1`.

**Logbook says "already submitted" but you haven't submitted**  
The page text detection may have false-positives. Check the screenshot saved as `logbook-YYYY-MM-DD.png`.

**Claude CLI fails / "Not logged in"**  
Run `claude` interactively to re-authenticate. Credentials are stored in `~/.claude/.credentials.json`.
Do NOT use `--bare` flag — it requires `ANTHROPIC_API_KEY` which is not used here.

**Chromium not found**  
Run `npx playwright install chromium` or set `CHROMIUM_PATH` in `.env`.

**PENS network not reachable from server**  
If running on a VPN-routed server, the PENS IP `202.9.85.72` may be blocked.
Add a bypass route: `ip route add 202.9.85.72 via <gateway> dev <interface>`

---

## License

MIT
