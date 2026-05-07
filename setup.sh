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

# Claude CLI
CLAUDE_BIN="${HOME}/.nvm/versions/node/$(node -e "require('fs').readdirSync(process.env.HOME+'/.nvm/versions/node').sort().reverse()[0]" 2>/dev/null)/bin/claude"
if ! command -v claude &>/dev/null && [ ! -f "$CLAUDE_BIN" ]; then
  warn "Claude CLI not found. Installing..."
  npm install -g @anthropic-ai/claude-code
  info "Claude CLI installed. Run 'claude' to log in (one-time browser auth)."
else
  info "Claude CLI found"
fi

section "2. Installing npm dependencies"
npm install
info "Dependencies installed"

section "3. Installing Playwright Chromium"
npx playwright install chromium
info "Chromium installed"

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
  read -p "  Matakuliah ID (from logbook dropdown, e.g. 204693): " mk_id
  read -p "  GitLab URL (leave blank to skip): " gl_url
  read -p "  GitLab private token (leave blank to skip): " gl_token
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
    -e "s|MATAKULIAH_ID=.*|MATAKULIAH_ID=${mk_id}|" \
    -e "s|GITLAB_URL=.*|GITLAB_URL=${gl_url}|" \
    -e "s|GITLAB_TOKEN=.*|GITLAB_TOKEN=${gl_token}|" \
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

section "6. Claude CLI login"
echo "Run the following to authenticate Claude CLI (one-time browser login):"
echo ""
echo "  claude"
echo ""
echo "After login, credentials are saved to ~/.claude/.credentials.json"

section "7. Test run"
echo "Run a quick test:"
echo ""
echo "  node submit-logbook.js        # test logbook submission"
echo "  node generate-laporan.js      # generate this week's laporan"
echo "  MINGGU_OVERRIDE=1 node generate-laporan.js  # generate for a specific week"
echo ""

section "8. Cron automation (optional)"
echo "Add to crontab for daily automation (Mon-Fri 19:00 WIB = 12:00 UTC):"
echo ""
echo "  crontab -e"
echo "  # Add:"
echo "  0 12 * * 1-5 cd $(pwd) && node submit-logbook.js >> ~/.kp-automation.log 2>&1"
echo "  0 12 * * 5   cd $(pwd) && node generate-laporan.js >> ~/.kp-automation.log 2>&1"
echo ""
echo -e "${GREEN}Setup complete!${NC}"
