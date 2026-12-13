# Shell Remote Admin — GitHub Pages (frontend saja)

Halaman statis ini hanya **menampilkan** status PC. Ia tidak menyimpan secret,
tidak mengeksekusi perintah, dan tidak berbicara langsung ke PC client.

Alur datanya:

```
PC client (Windows, di jaringan mana pun)
  └─ agent PowerShell ──WSS/HTTPS──► Backend Shell Remote Admin (di servermu)
                                        │  ├─ MongoDB (linkwiredb)
                                        │  └─ publish status ──► HiveMQ publik (MQTT retained)
GitHub Pages ini ◄── subscribe WSS ─────┘
```

Remote shell tetap lewat backend (endpoint admin terautentikasi di server),
**bukan** lewat broker publik ini. Broker publik hanya membawa data pantauan
read-only: hostname, IP, user, OS, status WinRM/SSH, uptime/RAM/disk/CPU, event.

## Deploy ke GitHub Pages

Folder ini **isinya yang kamu kirim ke GitHub** (boleh jadi root repo, boleh subfolder):

```
index.html  style.css  app.js  config.js  .nojekyll  README.md
```

1. Buat repo, push semua file di folder ini ke branch `main`.
2. Repo → **Settings → Pages** → Source: **Deploy from a branch** → `main` / `(root)` → Save.
3. Halaman akan live di `https://username.github.io/nama-repo/`.

## Konfigurasi

Ubah di `config.js` (atau lewat panel **Pengaturan** di halaman, tersimpan di browser):

| Field | Default | Keterangan |
|---|---|---|
| Broker MQTT | `wss://broker.hivemq.com:8884/mqtt` | HiveMQ publik (WSS wajib karena GitHub Pages HTTPS) |
| Topic prefix | `linkwire/shellremoteadmin/v1` | Harus sama dengan `MQTT_TOPIC_PREFIX` di `.env` backend server |
| Alamat backend | *(kosong)* | Alamat publik backend di servermu, untuk tombol download script client saja |

Topic yang dibaca halaman:

- `linkwire/shellremoteadmin/v1/pcs/<HOSTNAME>/status` — retained, JSON per PC
- `linkwire/shellremoteadmin/v1/events` — JSON event (PC terhubung, exec audit ringkas)

## Backend di server

Di folder aplikasi utama (bukan folder ini), `.env` server perlu:

```ini
MQTT_ENABLED=true
MQTT_BROKER_HOST=broker.hivemq.com
MQTT_BROKER_PORT=8883
MQTT_TLS=true
MQTT_TOPIC_PREFIX=linkwire/shellremoteadmin/v1
# MQTT_USERNAME / MQTT_PASSWORD kosong untuk broker publik HiveMQ
```

Lalu restart service backend. Backend publish ulang semua status PC
(retained) tiap 60 detik, jadi halaman GitHub langsung terisi saat dibuka.

## ⚠️ Keamanan broker publik

Broker HiveMQ publik siapa pun bisa membaca **dan** mem-publish ke topic yang
sama. Karena itu desainnya:

- Halaman ini **hanya menampilkan** — payload dari broker tidak pernah
  dieksekusi apa pun.
- Backend **tidak pernah** mem-publish credential, token, atau output shell ke MQTT.
- Untuk produksi serius, arahkan backend & halaman ke broker milikmu sendiri
  (HiveMQ Cloud / EMQX / Mosquitto + WSS) dan ganti `brokerUrl` + credentials
  di config — topik & format payload tidak berubah.
