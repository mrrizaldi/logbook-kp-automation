# logbook-kp-automation

Automates the PENS KP (Kerja Praktik) daily logbook and the weekly laporan PDF at
[online.mis.pens.ac.id](https://online.mis.pens.ac.id).

Two things run on a schedule, and one of them deliberately stops short of finishing:

| When | What | Sends? |
|---|---|---|
| Mon–Fri 19:00 WIB | Submit the daily logbook over plain HTTP, retrying until 23:59 if the site misbehaves | ✅ submits |
| Fri 19:30 WIB | Generate the weekly laporan PDF | ❌ **renders only** — Telegram gets the path, not the file |

The laporan is not auto-sent on purpose: it is a document a supervisor grades, and a model
writing it unsupervised has already been caught citing a file that does not exist. Read it,
then send it yourself.

---

## How it works

```
                    ┌─ github-commits.js ─── gh api, ALL branches, WIB day/range
                    │
submit-logbook.js ──┤   generate-kegiatan.js ── Sumopod (MiniMax) → sanitize.js
  pure HTTP, no     │              │
  browser at all    └──────────────┘
        │
        └─→ CAS login → scrape week + form identity → POST → GET to verify


generate-laporan.js ──┬─ github-commits.js  (Mon–Fri of the current week)
                      ├─ code-snippets.js   (REAL code, taken from commit patches)
                      ├─ project-knowledge.md
                      └─ Sumopod (deepseek-v4-pro) → JSON → validate → Chromium → A4 PDF
```

Nothing here shells out to an LLM CLI. Every model call is HTTP to Sumopod, keyed by
`SUMOPOD_API_KEY`, which is read from the environment and **never** from `.env`.

---

## Prerequisites

| Tool | Version | Why |
|---|---|---|
| Node.js | **20+** (tested on 26.4) | native `fetch`, `headers.getSetCookie()` |
| `gh` CLI | any, authenticated | the only commit source — no repo token in `.env` |
| Playwright Chromium | auto | renders the laporan PDF. The logbook needs no browser |
| Telegram bot | ×2 | one for the logbook, one for monitoring — see below |
| systemd (user) | — | scheduling. Cron works too, but see *Scheduling* |

---

## Quick start

```bash
git clone https://github.com/mrrizaldi/logbook-kp-automation.git
cd logbook-kp-automation
npm install
bash setup.sh          # interactive wizard: checks gh, installs Chromium, writes .env
```

Then put the LLM key somewhere outside the repo:

```bash
sudo install -m 640 -o root -g "$USER" /dev/null /etc/sumopod.env
echo 'SUMOPOD_API_KEY=sk-...' | sudo tee /etc/sumopod.env >/dev/null
```

---

## Configuration

`.env` (gitignored) — copy from `.env.example`:

| Variable | Required | Description |
|---|---|---|
| `PENS_USERNAME` | ✅ | PENS email, e.g. `you@it.student.pens.ac.id` |
| `PENS_PASSWORD` | ✅ | PENS/CAS password |
| `STUDENT_NAMA` | ✅ | Full name, printed on the laporan cover |
| `STUDENT_NRP` | ✅ | NRP |
| `STUDENT_KELAS` | — | Class string, e.g. `4 D4 IT A` |
| `STUDENT_PT` | ✅ | Company you do KP at |
| `STUDENT_DOSEN` | ✅ | Supervisor's full name and titles |
| `KP_START` | ✅ | First Monday of the **current** KP period, `YYYY-MM-DD` |
| `GITHUB_REPOS` | ✅ | Comma-separated `owner/repo` list |
| `GITHUB_AUTHOR` | ✅ | GitHub username whose commits count |
| `TELEGRAM_TOKEN` | ✅ | Monitoring bot — laporan + alerts |
| `TELEGRAM_LOGBOOK_TOKEN` | ✅ | **Separate** bot for the logbook (see below) |
| `TELEGRAM_CHAT_ID` | ✅ | Your chat ID, via [@userinfobot](https://t.me/userinfobot) |
| `JAM_MULAI` / `JAM_SELESAI` | — | Logbook hours, default `09:00` / `17:00` |
| `CHROMIUM_PATH` | — | Override Chromium; auto-detected from `~/.cache/ms-playwright` |

Not in `.env`:

| Variable | Where | Description |
|---|---|---|
| `SUMOPOD_API_KEY` | `/etc/sumopod.env` (`640 root:you`) | LLM key. Kept out of the repo on purpose |
| `MINGGU_OVERRIDE` | shell only | Force a week number. Never set by the timers |
| `KP_MINGGU_MAX` | shell only | Weeks in the period, default `12` |
| `RETRY_INTERVAL_MS`, `RETRY_MAX_ATTEMPTS` | shell only | **Testing only.** The units never set these |

### Why two Telegram bots

The monitoring bot is long-polled by another process (`getUpdates`). `sendMessage` never
conflicts, but the moment the logbook bot needs `getUpdates` too — for the planned
"no commits today, ask the human" flow — sharing one token means **HTTP 409** and one of
them dies silently. Splitting them now costs one `@BotFather` conversation.

---

## Usage

### Logbook

```bash
node submit-logbook.js "teks kegiatan"                # submit
echo "teks kegiatan" | node submit-logbook.js         # from stdin
node submit-logbook.js --dry-run "teks"               # build the body, send NOTHING
node submit-logbook.js --retry-until=23:59 "teks"     # retry every 5 min until 23:59 WIB
MINGGU_OVERRIDE=3 node submit-logbook.js "teks"       # backfill a missed week
node submit-logbook.js --self-test                    # offline, no network
```

Exit codes: **0** success · **1** error · **2** already submitted today.

`submit-logbook.js` does not write its own text. `run-logbook.sh` is the glue the timer runs:
it calls `generate-kegiatan.js` once, then passes the result in.

```bash
./run-logbook.sh --retry-until=23:59
# 0 success · 2 already submitted · 3 no commits today · 1 failed
```

### Laporan

```bash
node generate-laporan.js --dry-run       # render PDF, send nothing
node generate-laporan.js --notify-only   # render PDF + text notice only  ← what the timer runs
node generate-laporan.js                 # render PDF and send it as a document
MINGGU_OVERRIDE=3 node generate-laporan.js --dry-run
```

### Pieces on their own

```bash
node github-commits.js 2026-08-10               # one WIB day, JSON
node github-commits.js 2026-08-10 2026-08-14    # a range (Mon–Fri)
node code-snippets.js <sha> [<sha>...]          # real code from those commits, JSON
node generate-kegiatan.js 2026-08-10            # commits → kegiatan text (exit 3 = no commits)
```

### Tests

`npm test` is deliberately not wired to a framework — each script self-checks:

```bash
node submit-logbook.js --self-test && node github-commits.js --self-test \
  && node generate-kegiatan.js --self-test && node code-snippets.js --self-test \
  && node generate-laporan.js --self-test
```

---

## Scheduling

Use **systemd user timers**, not cron. `journalctl` gives a per-run trace; cron fails
silently. Unit files are versioned in [`systemd/`](systemd/).

```bash
cp systemd/logbook-*.service systemd/logbook-*.timer ~/.config/systemd/user/
# edit WorkingDirectory + PATH in both .service files to match your machine
loginctl enable-linger "$USER"
systemctl --user daemon-reload
systemctl --user enable --now logbook-submit.timer logbook-laporan.timer
systemctl --user list-timers --all
```

Three things that are easy to get wrong:

- **`loginctl enable-linger` is mandatory.** Without it the user manager exits when your SSH
  session closes and the timers never fire. This is the quietest failure mode there is —
  check with `loginctl show-user "$USER" -p Linger`.
- **Write `Environment=PATH=` out in full.** Do not inherit it. On the reference machine
  `/usr/bin/npm` is a dangling symlink into a deleted `~/.nvm`.
- **`SuccessExitStatus=0 2 3`.** Exit 2 (already submitted) and 3 (no commits) are valid
  answers, not failures. Without this the journal fills with fake failures every day.

`Type=oneshot` already disables the start timeout (`TimeoutStartUSec=infinity`), so the retry
loop is not at risk of being killed at 90 s. The unit still sets `TimeoutStartSec=21600`
explicitly rather than relying on a default that differs from the manager default.

If you must use cron, remember it will not have the right `PATH` and the retry loop will
outlive a naive `MAILTO` setup. The units are the supported path.

---

## Retry

The MIS site misbehaves often enough that a single 19:00 attempt is not enough.

`--retry-until=HH:MM` (off by default) retries every 5 minutes, **always starting again from
the CAS login** — a stale session is a plausible cause of failure, so resuming mid-flow would
just repeat it. The cookie jar is cleared each attempt.

This is safe because **idempotency comes from the server**: attempt *n+1* fetches the week's
fragment, sees the row attempt *n* created, and stops with exit 2. There is no local state
file that can lie about what happened.

The kegiatan text is generated **once**, before the loop. Regenerating per attempt would burn
tokens and let each attempt submit a different sentence.

| Retried (transient) | Stops immediately (deterministic) |
|---|---|
| timeouts, `ECONNREFUSED`, `ECONNRESET`, `fetch failed` | text tripped the server's word filter |
| HTTP 5xx | matakuliah missing from the dropdown |
| CAS login failed | `valMinggu` mismatch |
| fragment did not parse | `kp_daftar` / `mahasiswa` not found |
| POST not verified | `SUMOPOD_API_KEY` missing, `gh` not authenticated |

Unknown errors default to *transient* — this exists for unnamed anomalies, and the waste is
bounded by the deadline and a hard 60-attempt cap.

Telegram gets **one** message when the first attempt fails, then silence, then **one** more on
success (naming which attempt and at what time) or on giving up. Sixty notifications about one
flaky site is noise, not information.

---

## How the laporan avoids making things up

This is the part that took the most work, so it is worth stating plainly.

**Code snippets are extracted, never written by the model.** `code-snippets.js` reads the
patches of this week's commits and keeps the post-change lines. The model receives those as
material with one instruction: copy them verbatim, write only the title and the explanation.

**The output is then checked, not trusted.** `enforceSnippets()` compares the returned code
against the original (whitespace-normalised). Different → overwritten with the original.
A `listingCaption` that is not one of the supplied paths → **the snippet is dropped**, not
patched. Captions carry `path @ sha` so a reader can open the commit and check.

**No material means no snippet.** The report ships without code rather than with invented
code. The validator rejects a snippet that appears when nothing was extracted.

**Prose is fenced too.** The list of files actually touched is part of the prompt, and naming
any other file as changed is forbidden.

Why all of this: an earlier draft cited `payment.service.ts` — a file that does not exist in
the repo — and claimed two more files had been updated when neither was touched by any commit
that week. One of the five file references was correct. In a graded document that is
misrepresentation, not a rounding error.

The report shape is validated before rendering: exactly 3 sections, at most 2 snippets, a
3-row comparison table, 4 impact bullets, and a two-paragraph closing. Failure → one retry →
Telegram alert, and **no half-finished PDF**.

---

## project-knowledge.md

Gitignored, because it describes a client's system. Copy the template and fill it in:

```bash
cp project-knowledge.example.md project-knowledge.md
```

It is injected verbatim into the laporan prompt and is the single biggest lever on report
quality. Two things earn their place:

- **An explicit list of table names.** Models translate `metode_pembayaran` into
  `payment_methods` and invent tables that were never there. Prose rules did not stop it;
  a literal list did.
- **A "this week" section**, updated each Friday before generating.

---

## Layout

```
├── submit-logbook.js      HTTP client for the logbook — no browser, retry built in
├── run-logbook.sh         glue the timer runs: kegiatan → submit (no pipe, see below)
├── generate-kegiatan.js   commits → daily kegiatan text (exit 3 = no commits)
├── generate-laporan.js    weekly laporan → validated JSON → Chromium → A4 PDF
├── github-commits.js      gh api, all branches, one WIB day or a range
├── code-snippets.js       real code from commit patches — the laporan's snippet source
├── sanitize.js            reject forbidden words, map characters the server eats
├── llm.js                 one Sumopod chat-completions helper, model per caller
├── telegram.js            sendMessage(text, token), sendDocument, sendAlert
├── config.js              reads .env; identity, KP_START, Chromium path
├── systemd/               the two service+timer pairs, versioned
├── setup.sh               interactive setup
└── project-knowledge.example.md
```

`run-logbook.sh` deliberately does **not** use a pipe. With `pipefail`, the submit exit code
overwrites the generator's, so "no commits today" (3) would masquerade as "failed" (1) and
nobody would learn that the text needs writing by hand.

---

## Models

| Caller | Model | `max_tokens` |
|---|---|---|
| `generate-kegiatan.js` | `MiniMax-M2.7-highspeed` | 2000 |
| `generate-laporan.js` | `deepseek-v4-pro` | 32000 |

What matters is **`max_output_tokens`, not the model's name.** `deepseek-v4-flash` was tried
and failed: its ceiling is 8192, the same as MiniMax, so asking for more is silently clamped
and the JSON truncates mid-object. `deepseek-v4-pro` allows 65535. Check `/v1/models` before
switching:

```bash
curl -s -H "Authorization: Bearer $SUMOPOD_API_KEY" https://ai.sumopod.com/v1/models \
  | python3 -m json.tool | grep -A3 max_output
```

`response_format` is `json_object` only. `json_schema` returns HTTP 200 with valid JSON that
quietly ignores the schema, so the shape is validated on our side instead.

---

## Notifications

| Event | Bot | Message |
|---|---|---|
| Logbook saved | logbook | ✅ date, week, hours, `nokplogbook`, and **the text as stored on the server** |
| Already submitted | logbook | ℹ️ what is already there |
| First attempt failed | logbook | ⚠️ will retry every 5 min until HH:MM — then silence |
| Gave up | logbook | ❌ attempt count + last error |
| Deterministic failure | logbook | ❌ cause, plus "not retried" |
| No commits today | logbook | ⚠️ write it by hand — nothing is invented |
| Laporan ready | monitoring | 📝 week number + path. **The PDF is not attached** |
| Any script failed | monitoring | ❌ step + error |

The success message quotes the text **read back from the server**, not the text that was sent,
so the server's punctuation-stripping is visible immediately.

---

## Troubleshooting

**Week number is wrong, or generation refuses to start**
`KP_START` must be the first Monday of the *current* period. A stale value silently produced
reports labelled "KP 24" forever; the week number is now range-checked and fails loudly
instead. The logbook does not use it at all — it scrapes the week from the page.

**`systemctl --user list-timers` shows nothing**
You are almost certainly on the wrong machine, or linger is off. The units live wherever the
scripts run:

```bash
ssh you@server 'systemctl --user list-timers --all; loginctl show-user "$USER" -p Linger'
```

**Logbook text arrives mangled**
The server replaces `, . : " ( )` with spaces and silently drops rows containing
`select|insert|update|delete|drop|union`. `sanitize.js` maps the former and **rejects** the
latter rather than repairing it. Note that "update" is ordinary Indonesian technical prose —
use *pembaruan* / *penyesuaian* / *penambahan*.

**Chromium not found**
`npx playwright install chromium`, or set `CHROMIUM_PATH`. Only the laporan needs it.

**PENS unreachable from a VPN-routed server**
`202.9.85.72` may be blocked from your VPS egress IP. Add a bypass route via the LAN gateway
and make it a systemd unit so it survives reboots and `wg-quick` restarts. Assert with
`ip route get 202.9.85.72` — never with `systemctl is-active`, which reported success for a
month while the route was gone.

**`npm` is broken but `node` works**
Check whether `/usr/bin/npm` points into a deleted version manager directory. This is why the
units spell out `PATH` instead of inheriting it.

---

## License

MIT
