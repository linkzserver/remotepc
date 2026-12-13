// Konfigurasi GitHub Pages (statis — aman, tidak ada secret di sini).
// Broker MQTT publik HiveMQ lewat WebSocket Secure (port 8884).
// Backend Shell Remote Admin (di server) mem-publish ke prefix ini.
window.SHELL_CONFIG = {
  brokerUrl: "wss://broker.hivemq.com:8884/mqtt",
  topicPrefix: "linkwire/shellremoteadmin/v1",

  // Alamat publik backend (server) — dipakai hanya untuk tombol
  // "Download install-remote.bat" / teks script di bagian atas.
  // Domain ngrok reserved server (stabil, bukan tunnel yang berganti jam-an).
  backendUrl: "https://santa-retorted-stadium.ngrok-free.dev",
};
