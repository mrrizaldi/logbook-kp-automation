#!/bin/sh
# run-logbook.sh — perekat untuk systemd: kegiatan dari commit hari ini, lalu submit.
#
# Dipisah dari unit dan TIDAK memakai pipa: dengan pipefail, exit code submit
# menimpa exit code generate, sehingga "tidak ada commit" (3) menyamar jadi
# "gagal" (1) dan manusia tidak pernah tahu harus menulis sendiri.
#
# Argumen skrip ini diteruskan apa adanya ke submit-logbook.js — unit systemd
# memakainya untuk --retry-until. generate-kegiatan.js TIDAK ikut diulang:
# teksnya dibuat sekali di sini, lalu dipakai untuk semua percobaan.
#
# Exit: 0 sukses · 2 entri hari ini sudah ada · 3 tidak ada commit · 1 gagal.
set -eu
cd "$(dirname "$0")"

set +e
kegiatan=$(node generate-kegiatan.js)
rc=$?
set -e

if [ "$rc" -eq 3 ]; then
  node -e 'require("./config");
    require("./telegram").sendMessage(
      "⚠️ <b>Logbook belum terisi</b>\nTidak ada commit hari ini, jadi teks tidak dikarang.\nTulis manual: <code>node submit-logbook.js \"...\"</code>",
      process.env.TELEGRAM_LOGBOOK_TOKEN)'
  exit 3
fi
[ "$rc" -eq 0 ] || exit "$rc"

exec node submit-logbook.js "$@" "$kegiatan"
