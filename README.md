# Peta Interaktif Titik PM & SPPG (ArcGIS Maps SDK for JavaScript)

Aplikasi web pemetaan interaktif untuk memvisualisasikan titik **SPPG**, **Satuan Pendidikan**, dan **Posyandu** di wilayah Kecamatan Kesamben, Kabupaten Jombang dari file Google Earth KML (`TITIK PM DAN SPPG.kml`), dilengkapi **autentikasi multi-level (RBAC)**, tampilan sesi berbeda per peran, persistensi override lokal, dan **audit log**.

## Struktur Proyek

```text
sppg-mapping-arcgis/
├── data/
│   ├── raw/
│   │   └── TITIK PM DAN SPPG.kml          # Data mentah Google Earth (tidak diubah)
│   └── processed/
│       ├── titik_pm_sppg.geojson          # Base GeoJSON bersih (121 titik, tidak diubah CRUD)
│       ├── titik_pm_sppg_overrides.json   # Override lokal CRUD (dibuat saat ada perubahan)
│       ├── audit_log.json                 # Log audit perubahan (diblokir akses statis, gitignored)
│       └── users_overrides.json           # Assignment SPPG/aktif akun (diblokir statis, gitignored)
├── scripts/
│   ├── convert_kml.py                     # Konverter KML → GeoJSON (Python 3 stdlib)
│   ├── serve.ps1                          # Server lokal + API Auth/RBAC/Persistensi (Windows PowerShell)
│   └── serve.py                           # Alternatif server statis aman (Python 3)
├── app/
│   ├── index.html                         # Login Gate, layout peta, panel role & modal CRUD
│   ├── main.js                            # Auth sessionStorage, RBAC guard, ArcGIS FeatureLayer
│   └── styles.css                         # Tema berbeda per role (superadmin/admin1/admin2/user)
├── .env.example                           # Template environment variable ARCGIS_API_KEY
├── .env                                   # Konfigurasi lokal (diabaikan Git)
├── .gitignore
└── README.md
```

## Akun Uji Lokal (Seed Accounts)

> Hanya untuk pengujian lokal di `127.0.0.1:8081`. Password di server disimpan sebagai hash SHA-256 + salt per akun.

| Role | Username | Email | Password | Nama | Wilayah (`scope_sppg`) |
| --- | --- | --- | --- | --- | --- |
| `superadmin` | `superadmin` | `superadmin@sppg.local` | `SuperAdmin#2026` | Administrator Pusat | `ALL` |
| `admin1` | `kepala.sppg` | `admin1@sppg.local` | `KepalaSppg#2026` | Kepala SPPG Kesamben | `SPPG KESAMBEN 2`, `SPPG JOMBANG PODOROTO KESAMBEN`, `SPPG JOMBANG JOMBATAN`, `SPPG CARANGREJO` |
| `admin2` | `lapangan` | `admin2@sppg.local` | `Lapangan#2026` | Asisten Lapangan | `ALL` (khusus input PM & catatan lapangan) |
| `user` | `viewer` | `user@sppg.local` | `Viewer#2026` | Pengamat Publik | `ALL` (read-only) |

## Matriks Peran & Hak Akses (RBAC)

| Kemampuan | `superadmin` | `admin1` (Kepala SPPG) | `admin2` (Lapangan) | `user` (Viewer) |
| --- | :---: | :---: | :---: | :---: |
| Melihat peta 121 titik, filter, pencarian, popup | ✅ | ✅ | ✅ | ✅ |
| Ubah angka PM (`balita`, `bumil`, `busui`) | ✅ | ✅ *(scope binaan)* | ✅ | ❌ |
| Ubah `akurasi_m` & `foto_url` | ✅ | ❌ | ✅ | ❌ |
| Catatan lapangan & tandai `needs_review` | ✅ | ✅ *(scope binaan)* | ✅ | ❌ |
| Validasi / approve (`verification_status`) & `data_belum_update` | ✅ | ✅ *(scope binaan)* | ❌ | ❌ |
| Tambah / Hapus titik & ubah kategori/nama/koordinat | ✅ | ❌ | ❌ | ❌ |
| Export GeoJSON (`GET /api/export`) | ✅ | ✅ | ❌ | ❌ |
| Lihat Audit Log (`GET /api/audit`) | ✅ | ✅ | ❌ | ❌ |
| Kelola akun & assignment `scope_sppg` | ✅ | ❌ | ❌ | ❌ |

## Tampilan Sesi Berbeda per Role

- **`superadmin`** *(Ungu / Emas)*: Panel **Admin Tools** (`+ Tambah Titik`, `Kelola Review`, `Export GeoJSON`, `Kelola Akun`, `Lihat Audit Log`), popup dengan tombol `Edit Data` & `Hapus Titik`.
- **`admin1`** *(Biru Tua)*: Panel **Dashboard Kepala SPPG** (switch `SPPG Binaan Saya` / `Semua Titik`, counter `Terverifikasi` vs `Perlu Validasi`, `Export Laporan`, `Audit Log`). Popup menampilkan `Validasi / Edit PM` khusus titik dalam scope binaan.
- **`admin2`** *(Hijau / Amber)*: Panel **Mode Lapangan** (tombol `Antrean 112 Titik Belum Ada PM`, `Quick Input PM`, `Tandai Review`). Popup hanya menampilkan `Input / Update PM` & `Tandai Review`.
- **`user`** *(Netral / Abu)*: **Mode Pantau Menyeluruh** (bersih tanpa panel form edit, tanpa tombol tambah/edit/hapus/ekspor).

## Endpoint Lokal (`scripts/serve.ps1`)

- `POST /api/auth/login` — login username/email + password → token Bearer (TTL 8 jam, disimpan di `sessionStorage`)
- `GET /api/auth/me` — validasi sesi aktif
- `POST /api/auth/logout` — hapus token sesi
- `GET /api/features` — GeoJSON gabungan (`titik_pm_sppg.geojson` + override lokal + titik baru − titik terhapus)
- `POST /api/features/update` — simpan perubahan dengan validasi role, field, dan `scope_sppg` di server
- `POST /api/features/create` — tambah titik (`superadmin` saja)
- `POST /api/features/delete` — hapus titik dari layer aktif (`superadmin` saja)
- `GET /api/audit` — baca audit log (`superadmin` & `admin1`)
- `GET /api/export` — unduh GeoJSON gabungan (`superadmin` & `admin1`)
- `GET /api/users` & `POST /api/users/update` — kelola assignment `scope_sppg` dan status aktif (`superadmin` saja)
- Keamanan statis: `/.env`, `/.env.*`, `/.git`, `/.gitignore`, `audit_log.json`, `users_overrides.json`, dan `titik_pm_sppg_overrides.json` diblokir (`403 Forbidden`).

## Menjalankan Server Lokal

1. *(Opsional)* Isi `ARCGIS_API_KEY` di `.env`. Jika dikosongkan, aplikasi otomatis memakai fallback **OSM** dan **Esri World Imagery**.
2. Jalankan server PowerShell (direkomendasikan untuk fitur Auth/RBAC & persistensi lokal):
   ```powershell
   # Default 8081; tambahkan -Port <nomor> hanya bila ingin mengganti port
   powershell -ExecutionPolicy Bypass -File .\serve.ps1

   # Atau langsung dari C:\Projects
   powershell -ExecutionPolicy Bypass -File C:\Projects\sppg-mapping-arcgis\scripts\serve.ps1 -Port 8081
   ```
3. Buka **http://127.0.0.1:8081/app/** di browser.

> Catatan: `scripts/serve.py` tetap tersedia untuk penyajian statis aman bila Python 3 terpasang, namun API Auth/RBAC/CRUD penuh saat ini diimplementasikan di `scripts/serve.ps1`.

## Status Verifikasi Browser

- **PASS** — superadmin: 121 titik, spinner tertutup, Retry/Login Ulang.
- **PASS** — admin1: 121 titik, spinner tertutup, Retry/Login Ulang.
- **PASS** — admin2: 121 titik, spinner tertutup, Retry/Login Ulang.
- **PASS** — user: 121 titik, spinner tertutup, mode read-only.
