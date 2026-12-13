"use strict";

/* Shell Remote Admin — GitHub Pages frontend.
 * Statis: subscribe status PC dari broker MQTT publik (HiveMQ) via WSS.
 * Backend (di server) yang mem-publish; halaman ini tidak pernah mengeksekusi
 * perintah dan tidak menyimpan secret apa pun selain pengaturan tampilan.
 */

const cfg0 = window.SHELL_CONFIG || {};
const storeKey = "shell_remote_admin_pages_settings_v1";

function loadSettings() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(storeKey) || "{}"); } catch (_) { saved = {}; }
  return {
    backendUrl: (saved.backendUrl || cfg0.backendUrl || "").replace(/\/$/, ""),
    brokerUrl: saved.brokerUrl || cfg0.brokerUrl || "wss://broker.hivemq.com:8884/mqtt",
    topicPrefix: (saved.topicPrefix || cfg0.topicPrefix || "linkwire/shellremoteadmin/v1").replace(/^\/|\/$/g, ""),
  };
}

const state = {
  settings: loadSettings(),
  pcs: new Map(),       // hostname(lower) -> payload terakhir dari MQTT
  events: [],           // feed lokal sesi ini
  prevStatus: new Map(),
  query: "",
  client: null,
};

const $ = (id) => document.getElementById(id);

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

function timeAgoFrom(epochSec) {
  if (!epochSec) return "-";
  const sec = Math.max(0, Math.floor(Date.now() / 1000) - Number(epochSec));
  if (sec < 10) return "baru saja";
  if (sec < 60) return `${sec} detik lalu`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} menit lalu`;
  const hr = Math.floor(min / 60);
  return hr < 24 ? `${hr} jam lalu` : `${Math.floor(hr / 24)} hari lalu`;
}

function fmtUptime(sec) {
  if (sec === null || sec === undefined) return "";
  const s = Number(sec);
  if (!isFinite(s)) return "";
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  return d > 0 ? `uptime ${d}h ${h}j` : `uptime ${h}j ${m}m`;
}

function displayStatus(pc) {
  const ts = Number(pc.ts || 0);
  if (!ts) return pc.status === "online" ? "online" : "pending";
  return (Date.now() / 1000 - ts) <= 180 ? "online" : "offline";
}

// --- notifikasi ---------------------------------------------------------------
function toast(title, sub) {
  const el = document.createElement("div");
  el.className = "toast";
  el.innerHTML = `🔔 <b>${esc(title)}</b>${sub ? `<div class="sub">${esc(sub)}</div>` : ""}`;
  $("toastWrap").appendChild(el);
  setTimeout(() => el.classList.add("hide"), 6000);
  setTimeout(() => el.remove(), 6400);
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain); gain.connect(ctx.destination);
    osc.frequency.value = 880; gain.gain.value = 0.05;
    osc.start(); osc.stop(ctx.currentTime + 0.18);
  } catch (_) { /* abaikan */ }
}

// --- render -------------------------------------------------------------------
function renderStats(list) {
  $("statTotal").textContent = list.length;
  $("statOnline").textContent = list.filter((p) => displayStatus(p) === "online").length;
  $("statOffline").textContent = list.filter((p) => displayStatus(p) === "offline").length;
  $("statPending").textContent = list.filter((p) => displayStatus(p) === "pending").length;
}

function telemetryLine(pc) {
  const bits = [];
  const up = fmtUptime(pc.uptimeSec); if (up) bits.push(up);
  if (pc.cpuPercent !== null && pc.cpuPercent !== undefined && pc.cpuPercent !== "") bits.push(`CPU ${pc.cpuPercent}%`);
  if (pc.memoryFreeMB) bits.push(`RAM bebas ${Math.round(Number(pc.memoryFreeMB) / 1024)} GB`);
  if (pc.diskCFreeGB) bits.push(`Disk C bebas ${pc.diskCFreeGB} GB`);
  return bits.join(" · ");
}

function renderGrid() {
  const list = [...state.pcs.values()].sort((a, b) => String(a.hostname).localeCompare(String(b.hostname)));
  renderStats(list);
  const q = state.query.toLowerCase();
  const shown = list.filter((pc) => !q ||
    [pc.hostname, pc.ip, pc.username, pc.label, (pc.ips || []).join(" ")].join(" ").toLowerCase().includes(q));

  $("emptyState").hidden = list.length !== 0;
  $("pcGrid").innerHTML = shown.map((pc) => {
    const st = displayStatus(pc);
    const tele = telemetryLine(pc);
    return `
    <article class="card ${esc(st)}">
      <div class="card-head">
        <span class="host">🖥️ ${esc(pc.hostname)}</span>
        <span class="status-pill ${esc(st)}">${esc(st.toUpperCase())}</span>
      </div>
      ${pc.label ? `<div class="label">${esc(pc.label)}</div>` : ""}
      <dl>
        <dt>IP</dt><dd>${esc(pc.ip || (pc.ips || []).join(", ") || "-")}</dd>
        <dt>User</dt><dd>${esc(pc.username || "-")}</dd>
        <dt>Sistem</dt><dd>${esc(pc.os || "-")}</dd>
        <dt>Terakhir</dt><dd>${timeAgoFrom(pc.ts)}</dd>
        ${tele ? `<dt>Mesin</dt><dd class="tele">${esc(tele)}</dd>` : ""}
      </dl>
      <div class="tags">
        <span class="tag ${pc.winrm ? "on" : ""}">WinRM ${pc.winrm ? "✓" : "—"}</span>
        <span class="tag ${pc.ssh ? "on" : ""}">SSH ${pc.ssh ? "✓" : "—"}</span>
        ${pc.agentVersion ? `<span class="tag on">agent v${esc(pc.agentVersion)}</span>` : ""}
      </div>
      <p class="desc" style="margin:0">Remote shell dijalankan dari dashboard backend di server (bukan dari halaman statis ini).</p>
    </article>`;
  }).join("");
}

function renderEvents() {
  $("eventFeed").innerHTML = state.events.length
    ? state.events.slice(0, 30).map((e) =>
        `<li class="event-${esc(e.type || "info")}">${esc(e.message || "-")}<span class="time">${esc(e.at || "")}</span></li>`).join("")
    : `<li>Belum ada event sesi ini.</li>`;
}

function addEvent(ev) {
  state.events.unshift(ev);
  if (state.events.length > 50) state.events.length = 50;
  renderEvents();
}

// --- script instalasi (dari backend) ------------------------------------------
function renderScript() {
  const base = state.settings.backendUrl;
  const pre = $("installScript");
  const bat = $("batBtn");
  if (!base) {
    pre.textContent = "# Atur alamat backend (server) pada panel Pengaturan di samping,\n# lalu script untuk PC client akan muncul di sini.";
    bat.removeAttribute("href");
    bat.style.opacity = "0.5";
    return;
  }
  bat.style.opacity = "1";
  // .bat dibuat LOKAL oleh halaman (Blob) — JANGAN diunduh langsung dari ngrok:
  // browser akan dihadang halaman peringatan ngrok (ERR_NGROK_6024).
  bat.removeAttribute("href");
  bat.onclick = (e) => {
    e.preventDefault();
    const lines = [
      "@echo off",
      "title Install Shell Remote Admin Agent",
      `powershell -ExecutionPolicy Bypass -Command "Invoke-WebRequest '${base}/install.ps1' -UseBasicParsing -UserAgent 'ShellRemoteAdmin-Installer/2.1' -Headers @{'ngrok-skip-browser-warning'='true'} -OutFile '%TEMP%\\install-remote.ps1'; Start-Process powershell -Verb RunAs -ArgumentList '-ExecutionPolicy Bypass -File \\"%TEMP%\\install-remote.ps1\\"' "`,
    ];
    const blob = new Blob([lines.join("\r\n") + "\r\n"], { type: "text/plain" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "install-remote.bat";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  };
  const cmd = `powershell -ExecutionPolicy Bypass -Command "Invoke-WebRequest '${base}/install.ps1' -UseBasicParsing -UserAgent 'ShellRemoteAdmin-Installer/2.1' -Headers @{'ngrok-skip-browser-warning'='true'} -OutFile $env:TEMP\\install-remote.ps1; Start-Process powershell -Verb RunAs -ArgumentList '-ExecutionPolicy Bypass -File $env:TEMP\\install-remote.ps1'"`;
  pre.textContent = cmd;
  $("copyBtn").onclick = async () => {
    try { await navigator.clipboard.writeText(cmd); }
    catch (_) {
      const r = document.createRange();
      r.selectNodeContents(pre);
      const sel = window.getSelection();
      sel.removeAllRanges(); sel.addRange(r);
      document.execCommand("copy");
    }
    $("copyBtn").textContent = "✅ Tersalin!";
    setTimeout(() => { $("copyBtn").textContent = "📋 Copy Script"; }, 2000);
  };
}

// --- MQTT ----------------------------------------------------------------------
function setBrokerBadge(text, cls) {
  const b = $("brokerBadge");
  b.textContent = `MQTT: ${text}`;
  b.className = `storage-badge ${cls || ""}`;
  b.classList.toggle("badge-ok", cls === "badge-ok");
  b.classList.toggle("badge-err", cls === "badge-err");
}

function handleStatusTopic(topic, payloadText) {
  const parts = topic.split("/");
  const hostFromTopic = parts[parts.length - 2] || "";
  if (!payloadText.trim()) {           // retained kosong = PC dihapus di backend
    const key = hostFromTopic.toLowerCase();
    if (state.pcs.delete(key)) { state.prevStatus.delete(key); renderGrid(); }
    return;
  }
  let pc;
  try { pc = JSON.parse(payloadText); } catch (_) { return; }
  if (!pc.hostname) pc.hostname = hostFromTopic;
  const key = String(pc.hostname).toLowerCase();

  const prev = state.prevStatus.get(key);
  const now = displayStatus(pc);
  const isNew = !state.pcs.has(key);
  state.pcs.set(key, pc);

  if (now === "online" && prev !== "online") {
    toast(`PC ${pc.hostname} terhubung!`, `${pc.ip || (pc.ips || [])[0] || "-"} · ${pc.username || "-"} · ${pc.os || ""}`);
  }
  state.prevStatus.set(key, now);
  void isNew;
  renderGrid();
}

function connectMqtt() {
  if (typeof window.mqtt === "undefined") {
    setBrokerBadge("library MQTT gagal dimuat (periksa koneksi internet)", "badge-err");
    $("mqttError").hidden = false;
    $("mqttError").textContent = "Library MQTT (CDN) gagal dimuat. Periksa koneksi internet lalu reload halaman.";
    return;
  }
  if (state.client) { try { state.client.end(true); } catch (_) {} }

  const { brokerUrl, topicPrefix } = state.settings;
  const clientId = `shellremoteadmin-ghpages-${Math.random().toString(16).slice(2, 10)}`;
  setBrokerBadge("menghubungkan…");
  const client = window.mqtt.connect(brokerUrl, {
    clientId,
    clean: true,
    reconnectPeriod: 5000,
    connectTimeout: 10000,
  });
  state.client = client;

  client.on("connect", () => {
    setBrokerBadge(`terhubung ke ${brokerUrl}`, "badge-ok");
    $("mqttError").hidden = true;
    client.subscribe(`${topicPrefix}/pcs/+/status`, { qos: 0 }, (err) => {
      if (err) addEvent({ type: "info", message: `Gagal subscribe status: ${err.message}`, at: "" });
    });
    client.subscribe(`${topicPrefix}/events`, { qos: 0 });
  });

  client.on("message", (topic, payload) => {
    const text = payload.toString();
    if (topic.endsWith("/status")) {
      handleStatusTopic(topic, text);
    } else if (topic.endsWith("/events")) {
      try {
        const ev = JSON.parse(text);
        addEvent(ev);
      } catch (_) { /* abaikan */ }
    }
  });

  client.on("error", (err) => {
    setBrokerBadge(`error: ${err.message}`, "badge-err");
    $("mqttError").hidden = false;
    $("mqttError").textContent = `Tidak bisa terhubung ke broker MQTT (${brokerUrl}). Periksa alamat broker & koneksi internet.`;
  });
  client.on("close", () => setBrokerBadge("terputus — mencoba lagi…"));
  client.on("offline", () => setBrokerBadge("offline — mencoba lagi…"));
}

// --- pengaturan ------------------------------------------------------------------
function fillSettingsForm() {
  $("sBackend").value = state.settings.backendUrl;
  $("sBroker").value = state.settings.brokerUrl;
  $("sPrefix").value = state.settings.topicPrefix;
}

$("settingsForm").addEventListener("submit", (e) => {
  e.preventDefault();
  state.settings = {
    backendUrl: $("sBackend").value.trim().replace(/\/$/, ""),
    brokerUrl: $("sBroker").value.trim() || "wss://broker.hivemq.com:8884/mqtt",
    topicPrefix: $("sPrefix").value.trim().replace(/^\/|\/$/g, "") || "linkwire/shellremoteadmin/v1",
  };
  try { localStorage.setItem(storeKey, JSON.stringify(state.settings)); } catch (_) {}
  state.pcs.clear();
  state.prevStatus.clear();
  renderGrid();
  renderScript();
  connectMqtt();
  toast("Pengaturan disimpan", "Menyambung ulang ke broker MQTT…");
});

$("searchBox").addEventListener("input", (e) => {
  state.query = e.target.value;
  renderGrid();
});

// status online/offline berubah seiring waktu walau tidak ada pesan baru
setInterval(renderGrid, 20000);

// --- init -------------------------------------------------------------------------
fillSettingsForm();
renderScript();
renderEvents();
renderGrid();
connectMqtt();
