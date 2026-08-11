# CLAUDE.md — online-mis-automation

Terakhir diperbarui: 10 Agustus 2026 (penjadwalan systemd + migrasi laporan ke Sumopod/GitHub).

## Apa ini

Automasi KP (Kerja Praktek) PENS di online.mis.pens.ac.id.

- **Logbook harian**: `submit-logbook.js` — klien HTTP murni, **tanpa browser**
- **Laporan mingguan**: `generate-laporan.js` — Sumopod + GitHub, render PDF via Chromium
- **Penjadwalan**: systemd **user timer**, Senin–Jumat 19:00 WIB (bukan cron)
- **Notifikasi**: bot Telegram `@logbook_autobot` (khusus logbook, terpisah dari bot monitoring)

Periode berjalan: **3 Agustus – 23 Oktober 2026**, tahun ajaran 2026/2027, semester 1 (Ganjil),
minggu 1–12, tempat KP **PT AIGRA EON INDONESIA**.

---

## Server

Semua skrip jalan di **192.168.31.221**, akses lewat SSH MCP (`.mcp.json`).
Direktori: `~/dev/online-mis-automation/`.

`sudo` lewat MCP **tidak bisa** — minta password, tidak ada NOPASSWD. Perubahan yang butuh
root harus dijalankan manusia di shell server.

---

## Penjadwalan: systemd user timer (BUKAN cron)

`~/.config/systemd/user/logbook-submit.{service,timer}` — unit **user**, bukan system.

Alasan memilih timer: `journalctl` memberi jejak per-run, sementara cron gagal senyap.
`Environment=` juga eksplisit, tidak menggantungkan diri pada PATH warisan.

```ini
# logbook-submit.timer
OnCalendar=Mon..Fri 19:00 Asia/Jakarta
Persistent=true          # homeserver mati jam 19:00 -> job dikejar saat hidup lagi
RandomizedDelaySec=0
```

- **`loginctl enable-linger mrrizaldi` WAJIB.** Tanpa linger, unit user mati begitu sesi SSH
  ditutup dan timer tidak pernah menyala. Ini mode gagal paling senyap di user timer.
  Cek: `loginctl show-user mrrizaldi -p Linger` → `Linger=yes`.
- **`Persistent=true` berguna di sini**, berbeda dengan `pens-route` yang pakai
  `OnUnitActiveSec` (di sana Persistent tidak ada artinya).
- **`RemainAfterExit` JANGAN dipasang** — unit akan tersangkut `active (exited)` dan
  `start` berikutnya jadi no-op.
- **`PATH` ditulis penuh**: `/usr/bin/npm` adalah symlink mati ke `~/.nvm`. `node` diambil
  dari `~/.proto/tools/node/26.4.0/bin`, `gh` dari `/usr/bin`.
- `EnvironmentFile=/etc/sumopod.env` — kunci LLM tidak pernah masuk repo.
- `SuccessExitStatus=0 2 3`: **2** entri hari ini sudah ada, **3** tidak ada commit.
  Keduanya jawaban sah, bukan kegagalan; tanpa ini journal penuh unit failed palsu.

**`ExecStart` menunjuk `run-logbook.sh`, bukan langsung `submit-logbook.js`.**
`submit-logbook.js` tidak membuat teksnya sendiri — kegiatan harus dipasok lewat argumen
atau stdin. Perekatnya **tidak boleh pipa**: dengan `pipefail`, exit code submit menimpa
exit code generate, sehingga "tidak ada commit" (3) menyamar jadi "gagal" (1) dan tidak
ada yang tahu bahwa teks harus ditulis manusia.

### Timer laporan mingguan

`logbook-laporan.{service,timer}` — `OnCalendar=Fri 19:30 Asia/Jakarta`, `Persistent=true`.
`WorkingDirectory`, `Environment=PATH`, dan `EnvironmentFile` disalin persis dari unit submit.
Tanpa `SuccessExitStatus`: `generate-laporan.js` hanya punya 0 sukses dan 1 gagal.

**`ExecStart` memakai `--notify-only`: PDF di-render tapi TIDAK dikirim otomatis.**
Yang dikirim cuma kabar teks berisi path-nya. Alasannya terukur, bukan kehati-hatian abstrak:
model pernah merujuk nomor migration yang salah, dan draf lama menyebut empat berkas yang
tidak ada atau tidak tersentuh. Dokumen yang dinilai pembimbing harus dibaca manusia sebelum
dikumpulkan. **Jangan ganti ke mode kirim otomatis.**

Tiga mode `generate-laporan.js`:

| Flag | PDF | Telegram |
|---|---|---|
| `--dry-run` | dirender | tidak ada apa pun |
| `--notify-only` | dirender | teks saja (dipakai timer) |
| (tanpa flag) | dirender | dokumen PDF dikirim |

```bash
systemctl --user list-timers --all                  # HARUS ada dua timer logbook-*
systemctl --user start logbook-submit.service       # uji manual (HATI-HATI: benar-benar POST)
journalctl --user -u logbook-submit -n 30 --no-pager
journalctl --user -u logbook-laporan -n 30 --no-pager
```

**Semua `systemctl --user` harus dijalankan DI SERVER.** Unit-nya ada di `ubuntu-server`,
bukan di laptop `debian-aldi`. Menjalankannya di laptop membalas `0 timers listed` dan
`Linger=no` — pernah terbaca sebagai "timer mati" padahal timernya sehat di server:

```bash
ssh mrrizaldi@192.168.31.221 'systemctl --user list-timers --all; loginctl show-user mrrizaldi -p Linger'
```

---

## Retry logbook

Situs MIS sering anomali. Tanpa retry, gagal pukul 19:00 berarti tidak ada yang mencoba lagi
sampai besok.

`--retry-until=HH:MM` (default MATI). Unit systemd memakai `--retry-until=23:59`.
Ulangi tiap **5 menit**, **selalu dari login CAS** — sesi basi termasuk penyebab gagal yang
masuk akal, jadi mengulang dari tengah cuma mengulangi kegagalan yang sama. `jar.clear()` di
awal tiap percobaan.

**Aman karena idempotensinya dari SERVER.** Percobaan kedua melihat entri percobaan pertama
di fragmen dan berhenti dengan exit 2. Tidak ada berkas status lokal yang bisa berbohong.
`retry-logbook.js` lama dihapus justru karena membaca `.last-submitted` yang sudah tiada.

**Teks kegiatan dibuat SEKALI** di `run-logbook.sh`, sebelum loop. Regenerasi tiap percobaan
membakar token dan membuat tiap percobaan mengirim kalimat berbeda — entri yang akhirnya
masuk jadi bukan yang sudah diperiksa.

### Transient vs deterministik

| Diulang (transient) | Berhenti (deterministik) |
|---|---|
| timeout, `ECONNREFUSED`, `ECONNRESET`, `fetch failed` | teks kena filter kata terlarang |
| HTTP 5xx | matakuliah `204725` tidak ada di dropdown |
| login CAS gagal | `valMinggu` tidak cocok dengan yang diminta |
| fragmen tidak termuat | `kp_daftar`/`mahasiswa` tidak ketemu di fragmen |
| POST tidak terverifikasi | `SUMOPOD_API_KEY` tidak terbaca, `gh` gagal |

**Default untuk galat yang tidak dikenal adalah transient.** Modul ini dibuat justru untuk
anomali MIS yang tidak bernama; pemborosan terburuknya sudah dibatasi tenggat dan
`RETRY_MAX_ATTEMPTS`. Kegagalan deterministik berhenti di percobaan pertama — menunggu lima
jam untuk error yang tidak akan berubah itu sia-sia, dan menyembunyikan penyebabnya di balik
puluhan kegagalan yang alasannya sama.

**5xx dijadikan error di `req()`**, tidak dibiarkan lolos jadi "parsing gagal" di hilir.
Klasifikasinya jadi jujur, bukan menebak dari gejala.

### Notifikasi: satu di awal, satu di akhir

| Kejadian | Telegram |
|---|---|
| percobaan 1 gagal | 1 pesan: "gagal, akan diulang tiap 5 menit sampai HH:MM" |
| percobaan 2..N gagal | **DIAM** — hanya journal |
| sukses di percobaan ke-N | pesan sukses, menyebut percobaan ke berapa dan pukul berapa |
| tenggat/batas terlewat | 1 pesan menyerah: jumlah percobaan + error terakhir |
| kegagalan deterministik | 1 pesan, disertai "tidak diulang" beserta sebabnya |

Enam puluh notifikasi untuk satu situs yang sedang ngadat bukan informasi, itu kebisingan.

### Dua penjaga yang berbeda tugas

- **Tenggat `--retry-until`** membandingkan jam dinding WIB **dan tanggalnya**. Perbandingan
  string `HH:MM` saja tidak bisa melihat pergantian hari: pukul `00:10` terbaca lebih kecil
  daripada batas `23:59` dan loop tidak akan pernah berhenti. Tanggal WIB awal ikut disimpan.
- **`RETRY_MAX_ATTEMPTS=60`** menangkap jam sistem yang aneh (NTP melompat, zona berubah).
  Ini bukan hiasan: saat menulis test, jam palsunya lupa mengganti tanggal dan loop lolos ke
  batas 60 — pengaman inilah yang menghentikannya.

`RETRY_INTERVAL_MS` dan `RETRY_MAX_ATTEMPTS` bisa ditimpa lewat env **hanya untuk pengujian**;
unit systemd tidak pernah menyetelnya.

### TimeoutStartSec

`Type=oneshot` **sudah** mematikan timeout start: unit terbaca `TimeoutStartUSec=infinity`
walau `DefaultTimeoutStartUSec=1min 30s`. Jadi retry tidak pernah berisiko terbunuh di 90
detik. Tetap ditulis eksplisit `TimeoutStartSec=21600` supaya tidak bergantung pada default
yang kebetulan berbeda dari default manager, dan supaya ada batas atas yang masuk akal —
retry 19:00 sampai 23:59 butuh ~5 jam.

**Tidak ada timer terpisah untuk retry.** Retry hidup di dalam proses yang sama.

---

## Alur logbook (HTTP, tanpa browser sama sekali)

Playwright sudah dibuang dari jalur ini. Node 26 punya `fetch` bawaan; dependensi hanya `dotenv`.

```
1. GET  https://login.pens.ac.id/cas/login?service=<MIS index>
        → ambil semua hidden field di <form id="fm1"> (saat ini: lt, _eventId)
2. POST hidden field + username + password ke action form itu
        → ikuti redirect MANUAL, mendarat di .../index.php?Login=1&halAwal=1
3. GET  https://online.mis.pens.ac.id/mEntry_Logbook_KP1.php
        → nomor minggu dari <body onload="showEntry_Logbook_KP1(2026, 1, N)">
4. GET  https://online.mis.pens.ac.id/entry_logbook_kp1.php
             ?valTahun=&valSemester=&valMinggu=N&sid=<acak>
        → fragmen: identitas form, dropdown matakuliah, dan tabel entri
5. POST ke URL YANG SAMA (entry_logbook_kp1.php),
        application/x-www-form-urlencoded, urutan parameter WAJIB:
        valnrpMahasiswa, valTahun, valSemester, Simpan=1, valMinggu, tanggal,
        jam_mulai, jam_selesai, kegiatan, sesuai_kuliah, matakuliah,
        kp_daftar, mahasiswa, Setuju=1, sid
6. GET  fragmen lagi → verifikasi baris bertanggal hari ini muncul
```

**Cookie jar wajib manual.** `redirect: 'follow'` membuang `Set-Cookie` di hop perantara,
dan login CAS akan gagal dengan gejala yang mirip "password salah". Pakai
`redirect: 'manual'` lalu panen cookie tiap hop.

**Respons POST tidak dibaca.** `stateChanged()` di `absen.js` memasang ulang
`onreadystatechange` di dalam handler-nya sendiri, jadi perilaku browser bukan acuan.
Keberhasilan HANYA ditentukan oleh GET verifikasi.

---

## Nilai form: di-scrape, bukan dari .env

`.env` **BUKAN** lagi sumber untuk `valTahun`, `valSemester`, `valMinggu`, `kp_daftar`,
`mahasiswa`, `nrp`. Semua diambil dari halaman tiap run:

| Nilai | Sumber |
|---|---|
| `valMinggu` | `onload="showEntry_Logbook_KP1(2026, 1, N)"` di halaman shell |
| `nrp`, `valTahun`, `valSemester` | `onClick="simpan_data_logbook1(nrp,tahun,semester,minggu)"` di fragmen |
| `kp_daftar`, `mahasiswa` | `<input type="hidden">` di fragmen |
| `matakuliah` | konstanta di `submit-logbook.js`, divalidasi ada di dropdown |

**Kenapa:** `.env` masih menyimpan `TAHUN=2025`, `KP_SEMESTER=2`, `MATAKULIAH_ID=204693`
dari periode lalu. Pola `process.env.X || default` membuat nilai basi itu menang, dan
run pertama benar-benar menarik fragmen minggu 2 **Desember 2025** — cek idempotensi jadi
membandingkan hari ini dengan tabel periode lalu. Jangan kembalikan pola itu.

Matakuliah periode ini: `204725` (TI045101 - Pengembangan Perangkat Lunak berbasis Agile).

---

## Idempotensi: dari server, bukan file lokal

`.last-submitted` **sudah dihapus** beserta `retry-logbook.js` yang membacanya.

Cek sekarang: GET fragmen minggu berjalan, parse baris `<tr>`, kolom **ke-2** adalah tanggal
format **`DD-MON-YY` huruf besar Inggris** (`04-AUG-26`). Bandingkan dengan hari ini di WIB.
Kalau sudah ada → exit 2, tidak submit.

- Nama bulan **hardcode** array Inggris. Jangan `toLocaleDateString` untuk nama bulan.
- Parser menyaring baris berdasarkan **bentuk** (≥6 `<td>` + kolom 2 cocok pola tanggal),
  bukan indeks — supaya tidak bisa digeser oleh isi tak terduga.

---

## Server MEMBUANG karakter dari teks kegiatan

Diukur dari 35 entri tersimpan (33 periode lalu + 2 periode ini). Panjang teks tidak berubah,
jadi karakter **diganti spasi**, bukan dihapus.

| Karakter | Nasib |
|---|---|
| `A-Z a-z 0-9` spasi `-` | selamat |
| `,` `.` `:` `"` `(` `)` | diganti spasi |
| `;` `/` `%` `'` `!` `?` `=` `#` `@` `_` `+` | belum pernah terkirim — **UNKNOWN** |

Bukti: `og:image` tersimpan jadi `og image`; `"Coming Soon"` jadi ` Coming Soon `;
kalimat hari ini `nonaktif,` jadi `nonaktif ` (spasi ganda).

`sanitize.js` memetakan ini sebelum kirim, dipakai bersama oleh generator dan pengirim:
`.`→` - ` (tanda hubung selamat, jadi batas kalimat tetap terlihat), `,` `;` `:`→spasi,
`&`→` dan ` (SEMUA, bukan yang pertama saja), `%`→` persen`, kutip dihapus, kurung→spasi.
Karakter di luar daftar aman diganti spasi **dan dilaporkan ke log**, tidak diam-diam.

Peringatan di halaman soal SELECT/INSERT/UPDATE/DELETE itu **filter sisi server** — tidak ada
jejaknya di `absen.js`. Efeknya baris **tidak tersimpan tanpa pesan error**. `sanitize.js`
menolak (bukan memperbaiki) teks yang memuat `select|insert|update|delete|drop|union`.
Kata "update" lumrah di tulisan teknis Indonesia — pakai pembaruan/penyesuaian/penambahan.

---

## Sumber commit: GitHub, bukan GitLab

GitLab Zero One Group **sudah dicabut habis** — tidak ada `GITLAB_URL`/`GITLAB_TOKEN` lagi di
`.env`, `config.js`, `setup.sh`, maupun README, supaya commit perusahaan lama tidak bisa
menyelinap ke logbook AIGRA EON.

`github-commits.js` pakai `gh api` (auth dari `~/.config/gh/hosts.yml`, tidak ada token di `.env`).

**Menyapu SEMUA branch, bukan hanya default.** Endpoint `/commits` default-nya branch utama;
kerja harian biasanya duduk di branch yang belum di-merge. Pernah kejadian: hanya `main` yang
dibaca, dan **separuh kerja hari itu tidak terlihat** — yang muncul cuma squash PR.

Squash merge di `main` tampil sebagai subjek asli + ` (#6)`, jadi dedup memakai kunci yang
membuang sufiks `(#N)` supaya tidak dihitung dua kali.

Jendela waktu **`+07:00` eksplisit di kedua ujung**, jangan `toISOString()`:

```
since = <hari-awal>T00:00:00+07:00
until = <hari-akhir>T23:59:59+07:00
```

`collect(day, endDay)` menerima rentang, dan modulnya bisa di-`require`
(blok CLI dijaga `require.main === module`). `generate-kegiatan.js` memakai satu hari;
`generate-laporan.js` memakai Senin–Jumat minggu berjalan dalam **satu** sapuan branch.

---

## LLM: Sumopod HTTP via llm.js

Claude CLI dan Codex CLI **sudah tidak dipakai di mana pun** — `~/.nvm` dihapus, jadi
`~/.nvm/versions/node/v22.20.0/bin/{claude,codex}` dua-duanya path mati. `CODEX_BIN` sudah
dihapus dari `config.js`; jangan dikembalikan.

`llm.js` → `POST https://ai.sumopod.com/v1/chat/completions`. Model dipilih pemanggil lewat
opsi `model`; jangan tambah konstanta model kedua di `llm.js`.

| Pemakai | Model | `max_tokens` |
|---|---|---|
| `generate-kegiatan.js` | `MiniMax-M2.7-highspeed` | 2000 |
| `generate-laporan.js` | **`deepseek-v4-pro`** | **32000** |

**Kenapa laporan pakai model dan plafon berbeda:** keluaran JSON laporan panjang (ringkasan +
2 paragraf latar belakang + tabel 3 baris + 3 section @2 paragraf + 2 cuplikan TypeScript +
4 bullet + 2 paragraf penutup) dan token reasoning ikut dipotong `max_tokens`. Pada plafon
8192 gagalnya berupa **JSON terpotong di tengah** dan laporan tidak terbit sama sekali.

**Yang menentukan bukan nama model, melainkan `max_output_tokens`-nya.** `/v1/models`
melaporkan:

| Model | `max_output_tokens` |
|---|---|
| `MiniMax-M2.7-highspeed` | 8192 (tidak dilaporkan, perilaku setara) |
| `deepseek-v4-flash` | **8192** |
| `deepseek-v4-pro` | **65535** |

`deepseek-v4-flash` sempat dipakai dan **gagal**: plafonnya sama dengan MiniMax, jadi
`max_tokens: 16000` hanya dijepit server lalu `finish_reason=length` dua kali berturut-turut.
Cek `/v1/models` sebelum mengganti model di sini:

```bash
set -a; . /etc/sumopod.env; set +a
curl -s -H "Authorization: Bearer $SUMOPOD_API_KEY" https://ai.sumopod.com/v1/models \
  | python3 -m json.tool | grep -A3 max_output
```

- `max_tokens: 2000` **minimal**. Token reasoning ikut dipotong `max_tokens`; pernah kena
  `finish_reason: "length"` pada 200 token untuk jawaban sebaris.
- `response_format: { type: "json_object" }` **saja**. **JANGAN `json_schema`** — MiniMax balas
  200 dengan JSON valid tapi mengabaikan schema diam-diam. Validasi sendiri di sisi kita.
- `finish_reason === "length"` → throw, jangan pakai hasil terpotong.
- Timeout 120s, retry 1x untuk network error / 5xx / 429.

**Cacat model yang sudah tertangkap dan harus tetap dijaga:**
1. Membungkus jawaban dalam pagar ` ```json ` walau `json_object` — dilucuti di `llm.js`.
2. Menyisipkan aksara CJK (`penambahan字段`) dan Kiril (`yang связывание data`).
   Validator memakai **allow-list Latin**, bukan blokir per-skrip.
3. Memakai kata terlarang server dari pesan commit.

Kunci API ada di **`/etc/sumopod.env`** (`640 root:mrrizaldi`), bukan di `.env` repo.
Dibaca lewat `set -a; . /etc/sumopod.env; set +a` di shell, atau `EnvironmentFile=` di unit systemd.

---

## Laporan mingguan (`generate-laporan.js`)

Sudah dimigrasikan: **Sumopod + GitHub**. Tidak ada Codex, tidak ada GitLab.

- Commit: `require('./github-commits')` → `collect(seninYMD, jumatYMD)`, semua branch.
- LLM: `askJson({ model: 'deepseek-v4-pro', maxTokens: 16000 })`,
  tetap `response_format: json_object`. **Jangan `json_schema`.**
- `--dry-run`: render PDF tapi **tidak** kirim ke Telegram. Pakai ini untuk menguji jalur
  laporan; tanpa flag itu PDF langsung terkirim begitu render selesai.
- Render PDF: **masih Playwright/Chromium**, dan itu memang tetap.
  `~/.cache/ms-playwright/chromium_headless_shell-1217/...` masih ada (185 MB, playwright-core
  1.59.1). Hanya jalur ini yang butuh browser; logbook murni HTTP.

**Validasi bentuk sebelum render.** Model mengabaikan schema diam-diam, jadi `validateReport()`
memeriksa: `sections.length === 3`, cuplikan kode ada di section 1 **dan** 2,
`tabelPerbandingan.length === 3`, `hasilDampak.length === 4`, dan `penutup` memuat pemisah
paragraf. Gagal → satu kali retry dengan pesan pelanggarannya → masih gagal → `sendAlert`
Telegram dan **berhenti**. Laporan setengah jadi lebih buruk daripada laporan yang tidak terbit.

### Cuplikan kode: diambil, tidak dikarang

Prompt lama menyuruh model "buat kode TypeScript yang REALISTIS", lalu `listingCaption`
menuliskan path berkas asli. Hasilnya kode karangan yang **tampak** diambil dari berkas nyata.
Draf 10 Agustus membuktikannya: Listing 2 mengklaim dari `payment.service.ts` — berkas yang
**tidak ada di repo** — dan prosanya menyebut `sales.service.ts` serta `audit-log.service.ts`
ikut diperbarui padahal keduanya tidak tersentuh commit minggu itu. Di dokumen yang dinilai
pembimbing, itu misrepresentasi, bukan sekadar tidak akurat.

`code-snippets.js` menyediakan bahan aslinya:

- Kode diambil dari **patch commit**, bukan isi berkas utuh — patch sudah memuat baris hasil
  perubahan berikut konteksnya. Baris `-` dibuang, `+` dan konteks dipertahankan.
- Saringan: hanya `.ts`/`.tsx`, buang lockfile dan snapshot, hunk minimal 4 baris,
  satu potongan per berkas. Potongan lebih dari **60 baris DIPOTONG, bukan dibuang**,
  dan jendelanya dipusatkan pada baris tambahan (3 baris konteks sebelum tambahan pertama)
  — awal hunk sering cuma import yang tidak menjelaskan pekerjaannya.
- **Batas berlaku pada POTONGAN, bukan pada berkas.** Batas per-berkas (>500 baris) yang
  dipakai sebentar itu salah sasaran: `master-data.service.ts` (606 baris) terbuang padahal
  justru perubahan terbesar minggu itu (+209/−4 dan +70/−5), sementara yang dikutip cuma
  belasan baris. Panjang berkas tidak mengatakan apa pun tentang keterbacaan potongannya.
- Prompt mengirim potongan itu sebagai BAHAN dengan perintah menyalin persis; model hanya
  menulis judul dan penjelasan.
- **`enforceSnippets()` tidak percaya pada perintah itu.** Kode hasil model dicocokkan dengan
  aslinya (normalisasi whitespace saja). Beda → ditimpa dengan yang asli. `listingCaption`
  bukan path yang diberikan → **cuplikan dibuang**, tidak ditambal. Caption final memuat
  `path @ sha` supaya pembaca bisa membuka commitnya dan mencocokkan.
- Daftar berkas yang diubah ikut dikirim ke prompt sebagai pagar prosa: model dilarang
  menyebut berkas di luar daftar itu sebagai ikut diubah.
- **Tidak ada bahan → semua `cuplikanKode` null dan laporan terbit tanpa cuplikan.**
  Validator menolak cuplikan yang muncul tanpa bahan asli. Jangan pernah menambal dengan
  karangan atau placeholder.

**Pemakaian token naik seiring `project-knowledge.md` tumbuh** — 8.599 → 11.001 → 14.023
untuk minggu yang sama. Plafon dinaikkan ke 32.000; pro sanggup 65.535. Kalau file konteks
ditambah lagi, periksa angka `llm:` di journal sebelum menganggapnya aman.

Terukur pada minggu 2 setelah saringan hunk: **9 potongan** terambil (termasuk
`master-data.service.ts`, 60 baris hasil pemotongan di sekitar `setPaymentMethodActive`),
model memilih 2, **77/77 baris identik** dengan sumbernya, nol penimpaan, dan 6/6 berkas yang
disebut prosa benar-benar tersentuh commit.

**Isi laporan ditentukan `project-knowledge.md`, bukan kode.** File itu di-inject bulat-bulat
ke prompt dan **gitignored** (memuat info perusahaan). Sudah ditulis ulang untuk
**Aigra — Mini POS & ERP budidaya jamur** (repo `aigra-id/mep`); konteks CCR/GCBC Zero One
Group sudah tidak ada, termasuk contoh kode Zod/Drizzle yang dulu di-hardcode di prompt.

Model terbukti **menerjemahkan nama tabel Indonesia jadi Inggris** (`metode_pembayaran` →
`payment_methods`) dan mengarang tabel yang tidak ada. Aturan prosa saja tidak cukup —
yang menyelesaikannya adalah **daftar nama tabel eksplisit** di `project-knowledge.md`
bagian "Nama Tabel". Kalau ada tabel baru, tambahkan ke daftar itu.

Bagian **"Konteks Minggu Ini"** di ujung `project-knowledge.md` paling menentukan mutu
laporan — perbarui tiap Jumat sebelum generate.

**`sanitize.js` TIDAK dipakai di jalur laporan.** Pembuangan tanda baca itu milik field
`kegiatan` di form MIS; laporan adalah PDF terpisah yang justru butuh tanda baca. Jangan
sampai bocor ke sini.

**Nomor minggu tidak lagi di-clamp.** Dulu `Math.min(n, 24)` diam-diam menerbitkan laporan
berlabel "KP 24" selamanya begitu `KP_START` basi. Sekarang di luar `1..MINGGU_MAX` → throw
dengan sebabnya. `MINGGU_MAX` default **12** (periode ini 12 minggu, periode lalu 24).

Tanggal dihitung sebagai **tanggal sipil** (`Date.UTC` tengah malam) lalu ditampilkan di
Asia/Jakarta. Mencampur `Date` waktu-lokal dengan `toLocaleString` adalah sumber bug
geser-satu-hari yang sudah pernah kena.

---

## Notifikasi Telegram

Dua bot, sengaja dipisah:

| Bot | Token | Dipakai |
|---|---|---|
| `@monitoring_aldi23_bot` | `TELEGRAM_TOKEN` | script lama + `openclaw-monitor` (long-polling) |
| `@logbook_autobot` (id 8645092669) | `TELEGRAM_LOGBOOK_TOKEN` | `submit-logbook.js` |

**Kenapa dipisah:** `openclaw-monitor` (pm2, `~/.openclaw/monitoring/detector`) memanggil
`bot.start()` grammY = long-polling `getUpdates` pada bot monitoring. `sendMessage` tidak pernah
bentrok, tapi begitu bot logbook perlu `getUpdates` untuk tanya-jawab, menumpang token lama =
**HTTP 409** dan salah satu mati diam-diam.

`telegram.js`: `sendMessage(text, token)` — token parameter, default bot lama supaya pemanggil
lama tidak berubah. Timeout 15s. **Notifikasi gagal ≠ submit gagal**; urutannya selalu
submit → verifikasi → baru notifikasi.

Tiga bentuk: SUKSES (tanggal, minggu, jam, `nokplogbook`, dan **teks hasil GET verifikasi** —
bukan yang dikirim, supaya efek pembuangan tanda baca langsung terlihat), SUDAH ADA, GAGAL
(langkah mana + error).

---

## Perintah

```bash
cd ~/dev/online-mis-automation

node submit-logbook.js --self-test          # offline, tanpa jaringan
node submit-logbook.js --dry-run "teks"     # sampai rakit body, TIDAK mengirim
node submit-logbook.js --retry-until=23:59 "teks"   # ulangi tiap 5 menit sampai 23:59
RETRY_INTERVAL_MS=2000 RETRY_MAX_ATTEMPTS=3 node submit-logbook.js --dry-run --retry-until=23:59 "t"
node submit-logbook.js "teks"               # kirim sungguhan
echo "teks" | node submit-logbook.js        # teks dari stdin
MINGGU_OVERRIDE=3 node submit-logbook.js "teks"   # isi minggu terlewat

node github-commits.js 2026-08-10                 # JSON commit hari itu
node github-commits.js 2026-08-10 2026-08-14      # rentang Senin-Jumat
node code-snippets.js <sha> [<sha>...]            # potongan kode asli, JSON

set -a; . /etc/sumopod.env; set +a
node generate-kegiatan.js 2026-08-10        # teks kegiatan dari commit
node generate-laporan.js --dry-run          # render PDF, TIDAK kirim
node generate-laporan.js                    # laporan minggu berjalan -> PDF -> Telegram
MINGGU_OVERRIDE=3 node generate-laporan.js  # minggu tertentu

# semua self-test (npm rusak, panggil node langsung)
node submit-logbook.js --self-test && node github-commits.js --self-test \
  && node generate-kegiatan.js --self-test && node code-snippets.js --self-test \
  && node generate-laporan.js --self-test
```

Exit code `submit-logbook.js`: **0** sukses · **1** error · **2** entri hari ini sudah ada ·
`generate-kegiatan.js` **3** = tidak ada commit hari ini (bukan error — sinyal untuk bertanya
ke manusia; tidak ada template karangan).

---

## Berkas

| Path | Isi |
|---|---|
| `submit-logbook.js` | klien HTTP logbook, tanpa browser |
| `sanitize.js` | dua lapis: tolak kata terlarang, petakan karakter tak aman |
| `github-commits.js` | commit via `gh api`, semua branch, satu hari atau rentang, bawa `sha` |
| `code-snippets.js` | potongan kode ASLI dari patch commit — bahan cuplikan laporan |
| `generate-kegiatan.js` | commit → teks kegiatan lewat `llm.js` |
| `llm.js` | helper Sumopod, dipakai bersama |
| `telegram.js` | `sendMessage(text, token)`, `sendDocument`, `sendAlert`, `api` |
| `config.js` | dotenv `quiet: true`; identitas mahasiswa, `KP_START`, Chromium |
| `generate-laporan.js` | laporan mingguan → PDF, Sumopod + GitHub + Chromium |
| `run-logbook.sh` | perekat systemd: kegiatan → submit, tanpa pipa |
| `~/.config/systemd/user/logbook-submit.{service,timer}` | penjadwalan, di luar repo |
| `/etc/sumopod.env` | kunci Sumopod, di luar repo |

---

## Jaringan

Server punya WireGuard (`wg0`) yang merutekan semua trafik lewat VPS 129.212.229.83.
PENS MIS (202.9.85.72) memblokir IP VPS itu.

`pens-route.service` + **`pens-route.timer`** memasang route bypass.

- **`RemainAfterExit` sudah DIHAPUS.** Kalau dikembalikan, unit akan tetap `active (exited)`
  dan `systemctl start` dari timer jadi no-op — timer terdaftar rapi tapi route tidak pernah
  dipasang ulang.
- **`ExecStop` sudah DIHAPUS.** Yang lama gagal (`RTNETLINK answers: No such process`) dan
  membuat unit masuk state failed.
- Timer: `OnBootSec=1min`, `OnUnitActiveSec=2min`. Konsekuensi: journal dapat satu entri tiap
  2 menit. Kalau terlalu berisik, naikkan ke 5min.
- `/usr/local/sbin/pens-route.sh` memilih gateway dinamis: enp3s0/192.168.31.1 dulu, lalu
  wlp2s0/192.168.18.1. Penentunya **curl nyata ke MIS setelah route dipasang**, bukan ping ke
  gateway — link UP dengan uplink mati tetap membalas ping.
- Dua target dipertahankan: `202.9.85.72/32` (MIS) dan `108.136.227.2/32` (AWS Jakarta,
  ada konsumen lain).

### Assertion yang benar

```bash
ip route get 202.9.85.72     # HARUS dev enp3s0 atau wlp2s0, BUKAN wg0
```

**JANGAN pakai `systemctl is-active pens-route`.** Unit itu pernah lapor `active` + 
`Result=success` selama sebulan (start 9 Juli) sementara route-nya sudah tersapu restart
wg-quick. Status unit bukan bukti route ada.

`openclaw-wan-failover.service` mengurus **policy rule 32765**; `pens-route` mengurus
**route /32 di tabel main**. Objek berbeda, jangan sampai saling timpa.

---

## Gotcha

1. **Setiap fragmen SELALU diawali `<script>alert('Hapus Data Gagal')</script>`** — bahkan pada
   GET polos tanpa parameter hapus apa pun, di semua minggu. Itu bug server. **Abaikan**, jangan
   dijadikan sinyal apa pun.
2. **Regex minggu harus toleran spasi**: `showEntry_Logbook_KP1(2026, 1, 2)` ada spasi setelah
   koma. Pola `\d+,\d+,\d+` mengembalikan null diam-diam. Kalau parsing gagal → berhenti,
   jangan fallback ke hitung tanggal.
3. **Tiga format tanggal dalam satu fragmen**: hidden `2026-08-10`, label kalender `10-08-2026`,
   tabel `04-AUG-26`. Yang dikirim ke server adalah bentuk `YYYY-MM-DD`.
4. **Body POST dirakit browser tanpa encoding** (konkatenasi mentah). Kita pakai
   `URLSearchParams` — encoding benar — tapi **urutan parameter dipertahankan persis**.
5. **Tombol hapus muncul dengan aturan waktu**: entri 10-AUG-26 punya
   `hapus_data_logbook(...,594409)`, entri 04-AUG-26 kolom hapusnya kosong. Aturan pastinya
   belum diketahui. **Jangan panggil fungsi itu.**
6. **dotenv v17 mencetak banner ke stdout.** Semua `require('dotenv').config()` wajib
   `{ quiet: true }`, kalau tidak stdout yang di-parse jadi kotor.
7. **`npm` global rusak**: `/usr/bin/npm` menunjuk `~/.nvm` yang sudah dihapus. Yang hidup ada di
   `~/.proto/tools/node/26.4.0/bin/npm`. `node` sendiri v26.4.0 dan normal (`/usr/bin/node`
   symlink ke proto). Karena itu `npm test` tidak jalan — panggil `node ... --self-test`
   satu per satu, dan `PATH` di unit systemd ditulis penuh.
8. **Radio `sesuai_kuliah` tidak memicu apa-apa.** Dropdown matakuliah sudah terisi saat fragmen
   dirender; tidak perlu menunggu AJAX (skrip lama menunggu 1500ms tanpa alasan). Nilai:
   Ya=1, Tidak=2. Kalau Tidak, `matakuliah` boleh kosong.

---

## Yang belum dikerjakan

- **Mutu isi laporan belum diaudit manusia.** Pipeline sudah terbukti jalan ujung-ke-ujung
  (dry-run minggu 2: 3 section, 2 cuplikan, PDF 125 KB), tapi satu keterangan cuplikan sempat
  merujuk migration 00004 untuk kolom `aktif` yang sebenarnya ada di 00005. Baca PDF-nya
  sebelum dikirim.
- **Belum ada timer untuk laporan mingguan.** Baru logbook harian yang terjadwal; laporan
  masih dipanggil manual tiap Jumat.
- **Bot logbook belum punya `getUpdates`** — baru kirim satu arah, jadi jalur "tidak ada commit,
  tanya manusia" masih berakhir di notifikasi Telegram, bukan tanya-jawab.
- **`.env` sudah dibersihkan**: `GITLAB_*`, `TAHUN`, `KP_SEMESTER`, `MATAKULIAH_ID` dihapus,
  dan `KP_START` dikoreksi `2025-12-15` → **`2026-08-03`** (Senin pertama periode berjalan;
  cocok dengan minggu 2 yang dilaporkan server untuk 10 Agustus).
