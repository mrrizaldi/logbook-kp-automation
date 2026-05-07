# Project Knowledge — [Your Project Name]

Copy this file to `project-knowledge.md` and fill it in with details about the
project you are doing KP at. This context is injected into the Claude prompt when
generating laporan mingguan, so the more detail you add, the richer the report.

---

## Gambaran Proyek

**Nama proyek**: [e.g., Platform Manajemen Aset Internal]
**Perusahaan**: [nama PT]
**Tech stack**: [e.g., React, Node.js, PostgreSQL, Docker]

Deskripsi singkat proyek dalam 2-3 kalimat. Apa fungsinya, siapa penggunanya,
dan apa masalah bisnis yang diselesaikan.

---

## Struktur Modul / Direktori Utama

```
src/
  modules/
    auth/      — autentikasi dan manajemen sesi
    inventory/ — CRUD aset dan pelacakan status
    reports/   — ekspor laporan PDF/Excel
  shared/      — komponen UI dan utilitas bersama
```

---

## Domain Terminology

| Istilah | Definisi |
|---------|---------|
| [Term A] | [Penjelasan singkat] |
| [Term B] | [Penjelasan singkat] |

---

## Status / Workflow Utama

Jelaskan lifecycle status data penting (misal: status dokumen, status aset, dll).

`Draft` → `Pending Approval` → `Active` → `Archived`

---

## Key Technical Patterns

Jelaskan pola arsitektur yang dipakai (misal: event-driven, CQRS, microservice, dll)
beserta alasan pemilihannya. Ini membantu Claude menulis penjelasan teknis yang akurat.

---

## Konteks Minggu Ini

(opsional — update tiap minggu untuk laporan yang lebih spesifik)

- Fokus: ...
- PR/Fitur yang dikerjakan: ...
- Kendala: ...
