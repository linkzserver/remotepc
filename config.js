// Konfigurasi GitHub Pages (statis — aman, tidak ada secret di sini).
// Broker MQTT publik HiveMQ lewat WebSocket Secure (port 8884).
// Backend Shell Remote Admin (di server) mem-publish ke prefix ini.
window.SHELL_CONFIG = {
  brokerUrl: "wss://broker.hivemq.com:8884/mqtt",
  topicPrefix: "linkwire/shellremoteadmin/v1",

  // Alamat publik backend (server) — dipakai hanya untuk tombol
  // "Download install-remote.bat" / teks script di bagian atas.
  // Isi dengan alamat tunnel dashboard dari sisi server, contoh:
  // "https://qgkwr-103-129-24-64.run.pinggy-free.link"
  // Kosongkan bila ingin mengisinya lewat panel Pengaturan di halaman.
  backendUrl: "",
};
