#!/usr/bin/env bash
# setup.sh — Interactive first-time setup for logbook-kp-automation
set -e

BOLD='\033[1m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; RED='\033[0;31m'; NC='\033[0m'
info()    { echo -e "${GREEN}[✓]${NC} $1"; }
warn()    { echo -e "${YELLOW}[!]${NC} $1"; }
section() { echo -e "\n${BOLD}── $1 ──────────────────────────────────────${NC}"; }

section "1. Checking prerequisites"

# Node.js
if ! command -v node &>/dev/null; then
  warn "Node.js not found. Install via nvm: https://github.com/nvm-sh/nvm"
  echo "  curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash"
  echo "  nvm install 22 && nvm use 22"
  exit 1
fi
info "Node.js $(node -v)"

# gh CLI — the only commit source. No LLM CLI is installed: all model calls go
# over HTTP to Sumopod, keyed by SUMOPOD_API_KEY.
if ! command -v gh &>/dev/null; then
  warn "gh CLI not found. Install: https://cli.github.com"
  exit 1
fi
if ! gh auth status &>/dev/null; then
  warn "gh is installed but not logged in. Run: gh auth login"
else
  info "gh CLI authenticated"
fi

section "2. Installing npm dependencies"
npm install
info "Dependencies installed"

section "3. Installing Playwright Chromium"
# Only generate-laporan.js needs a browser, to render the PDF.
# submit-logbook.js is pure HTTP.
npx playwright install chromium
info "Chromium installed (dipakai HANYA untuk render PDF laporan)"

section "4. Configuring .env"
if [ -f .env ]; then
  warn ".env already exists — skipping. Edit it manually if needed."
else
  cp .env.example .env
  echo ""
  echo "Fill in the following values in .env:"
  echo ""

  read -p "  PENS username (e.g. yourusername@it.student.pens.ac.id): " pens_user
  read -s -p "  PENS password: " pens_pass; echo
  read -p "  Student full name: " nama
  read -p "  NRP: " nrp
  read -p "  Class (e.g. 3 D4 IT A): " kelas
  read -p "  Company name (PT ...): " pt
  read -p "  Supervisor name (dosen): " dosen
  read -p "  KP start date (YYYY-MM-DD, first Monday): " kp_start
  read -p "  GitHub repos (owner/repo, comma-separated): " gh_repos
  read -p "  GitHub username (commit author): " gh_author
  read -p "  Telegram bot token: " tg_token
  read -p "  Telegram chat ID: " tg_chat

  sed -i \
    -e "s|PENS_USERNAME=.*|PENS_USERNAME=${pens_user}|" \
    -e "s|PENS_PASSWORD=.*|PENS_PASSWORD=${pens_pass}|" \
    -e "s|STUDENT_NAMA=.*|STUDENT_NAMA=${nama}|" \
    -e "s|STUDENT_NRP=.*|STUDENT_NRP=${nrp}|" \
    -e "s|STUDENT_KELAS=.*|STUDENT_KELAS=${kelas}|" \
    -e "s|STUDENT_PT=.*|STUDENT_PT=${pt}|" \
    -e "s|STUDENT_DOSEN=.*|STUDENT_DOSEN=${dosen}|" \
    -e "s|KP_START=.*|KP_START=${kp_start}|" \
    -e "s|GITHUB_REPOS=.*|GITHUB_REPOS=${gh_repos}|" \
    -e "s|GITHUB_AUTHOR=.*|GITHUB_AUTHOR=${gh_author}|" \
    -e "s|TELEGRAM_TOKEN=.*|TELEGRAM_TOKEN=${tg_token}|" \
    -e "s|TELEGRAM_CHAT_ID=.*|TELEGRAM_CHAT_ID=${tg_chat}|" \
    .env

  info ".env configured"
fi

section "5. Project knowledge"
if [ -f project-knowledge.md ]; then
  info "project-knowledge.md already exists"
else
  cp project-knowledge.example.md project-knowledge.md
  warn "project-knowledge.md created from template — edit it to describe your KP project."
  warn "This file is gitignored (it may contain company-specific info)."
fi

section "6. Auth"
echo "GitHub commits use the gh CLI:"
echo ""
echo "  gh auth login"
echo ""
echo "The LLM key is read from SUMOPOD_API_KEY (see /etc/sumopod.env), never .env"

section "7. Test run"
echo "Offline self-tests (no network, no POST):"
echo ""
echo "  node submit-logbook.js  --self-test"
echo "  node github-commits.js  --self-test"
echo "  node generate-kegiatan.js --self-test"
echo "  node code-snippets.js   --self-test"
echo "  node generate-laporan.js --self-test"
echo ""
echo "Dry runs (talk to the network, still send nothing):"
echo ""
echo "  node submit-logbook.js --dry-run \"teks kegiatan\"   # no POST"
echo "  node generate-laporan.js --dry-run                  # renders PDF, sends nothing"
echo ""

section "8. Scheduling (systemd user timers, not cron)"
echo "Unit files live in systemd/ — copy them and enable:"
echo ""
echo "  cp systemd/logbook-*.{service,timer} ~/.config/systemd/user/"
echo "  loginctl enable-linger \"$USER\"    # WAJIB: tanpa ini timer mati saat logout"
echo "  systemctl --user daemon-reload"
echo "  systemctl --user enable --now logbook-submit.timer logbook-laporan.timer"
echo "  systemctl --user list-timers --all"
echo ""
warn "Edit the copied unit files: WorkingDirectory dan PATH masih menunjuk mesin asal."
echo ""
echo -e "${GREEN}Setup complete!${NC}"
echo -e "${GREEN}Setup complete!${NC}"
