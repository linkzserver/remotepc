"use strict";

/* Shell Remote Admin — GitHub Pages frontend.
 * Statis: subscribe status PC dari broker MQTT publik (HiveMQ) via WSS.
 * Login user/password diverifikasi backend (MongoDB) -> token sesi.
 * Remote Shell dieksekusi backend atas nama sesi login tsb; halaman ini
 * sendiri tidak menyimpan password (hanya token sesi di localStorage).
 */

const cfg0 = window.SHELL_CONFIG || {};
const storeKey = "shell_remote_admin_pages_settings_v1";

function loadSettings() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(storeKey) || "{}"); } catch (_) { saved = {}; }
  // Backend lama berbasis tunnel yang sudah mati (mis. Pinggy) jangan dipakai lagi:
  // buang alamat tersimpan seperti itu dan pakai backendUrl bawaan config.js (ngrok).
  const savedBackend = String(saved.backendUrl || "").trim();
  const staleBackend = /pinggy/i.test(savedBackend);
  return {
    backendUrl: ((staleBackend ? "" : savedBackend) || cfg0.backendUrl || savedBackend).replace(/\/$/, ""),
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
  sessionToken: localStorage.getItem("sr_session_token") || "",
  mqttStarted: false,
  term: { hostname: "", pcId: "", busy: false, history: new Map() }, // history: hostname -> [{text, cls}]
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
    <article class="card ${esc(st)}" data-host="${esc(pc.hostname)}" data-pcid="${esc(pc.pcId || "")}">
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
      <div class="card-actions">
        <button class="btn small primary" data-action="shell" ${st === "online" ? "" : "disabled"}>💻 Remote Shell</button>
        <button class="btn small danger" data-action="uninstall" ${st === "online" ? "" : "disabled title=\"PC offline — uninstall dari jauh tidak bisa, jalankan uninstall manual di PC\""}>🗑️ Hapus Agent</button>
        ${pc.sshCommand ? `<button class="btn small" data-action="copyssh">📋 Copy SSH</button>` : ""}
      </div>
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

// --- login sesi (backend/MongoDB) ---------------------------------------------
function backendBase() { return state.settings.backendUrl; }

function saveSession(token) {
  state.sessionToken = token || "";
  if (token) localStorage.setItem("sr_session_token", token);
  else localStorage.removeItem("sr_session_token");
}

async function backendFetch(path, options = {}) {
  const headers = { ...(options.headers || {}), "ngrok-skip-browser-warning": "true" };
  if (state.sessionToken) headers["X-Session-Token"] = state.sessionToken;
  const res = await fetch(`${backendBase()}${path}`, { ...options, headers });
  return res;
}

function showLogin(msg) {
  $("loginOverlay").hidden = false;
  const err = $("loginError");
  if (msg) { err.textContent = msg; err.hidden = false; } else { err.hidden = true; }
  setTimeout(() => $("loginUser")?.focus(), 50);
}

function hideLogin() { $("loginOverlay").hidden = true; }

async function checkSession() {
  if (!state.sessionToken || !backendBase()) { showLogin(); return false; }
  try {
    const res = await backendFetch("/api/auth/me");
    if (res.ok) { hideLogin(); return true; }
  } catch (_) { /* backend tidak terjangkau — tampilkan login */ }
  saveSession("");
  showLogin("Sesi berakhir atau backend tidak terjangkau. Silakan login lagi.");
  return false;
}

function startMqttOnce() {
  if (!state.mqttStarted) { state.mqttStarted = true; connectMqtt(); }
}

$("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = $("loginError");
  err.hidden = true;
  $("loginBtn").disabled = true;
  $("loginBtn").textContent = "Memeriksa…";
  try {
    const res = await fetch(`${backendBase()}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "ngrok-skip-browser-warning": "true" },
      body: JSON.stringify({
        username: $("loginUser").value.trim(),
        password: $("loginPass").value,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.token) {
      err.textContent = data.error || `Login gagal (HTTP ${res.status}). Periksa username/password dan alamat backend.`;
      err.hidden = false;
      return;
    }
    saveSession(data.token);
    $("loginUser").value = "";
    $("loginPass").value = "";
    hideLogin();
    startMqttOnce();
    toast(`Selamat datang, ${data.user?.username || ""}`, "Sesi login aktif di browser ini.");
  } catch (ex) {
    err.textContent = `Tidak bisa menghubungi backend (${backendBase()}). Periksa alamat backend & koneksi internet.`;
    err.hidden = false;
  } finally {
    $("loginBtn").disabled = false;
    $("loginBtn").textContent = "Login";
  }
});

$("logoutBtn")?.addEventListener("click", async () => {
  try { await backendFetch("/api/auth/logout", { method: "POST" }); } catch (_) {}
  saveSession("");
  $("loginUser").value = "";
  $("loginPass").value = "";
  showLogin("Kamu sudah logout.");
});

// --- terminal Remote Shell --------------------------------------------------------
function termLines(host) {
  if (!state.term.history.has(host)) state.term.history.set(host, []);
  return state.term.history.get(host);
}

function appendTermLine(host, text, cls) {
  const lines = termLines(host);
  lines.push({ text, cls: cls || "" });
  if (lines.length > 500) lines.splice(0, lines.length - 500);
  if (state.term.hostname === host) {
    const div = document.createElement("div");
    div.className = `term-line ${cls || ""}`;
    div.textContent = text;
    const box = $("termTranscript");
    box.appendChild(div);
    box.scrollTop = box.scrollHeight;
  }
}

function paintTranscript(host) {
  const box = $("termTranscript");
  box.innerHTML = "";
  for (const l of termLines(host)) {
    const div = document.createElement("div");
    div.className = `term-line ${l.cls || ""}`;
    div.textContent = l.text;
    box.appendChild(div);
  }
  box.scrollTop = box.scrollHeight;
}

function openTerminal(pc) {
  const host = String(pc.hostname || "");
  state.term.hostname = host;
  state.term.pcId = String(pc.pcId || "");
  $("termTitle").textContent = `💻 Remote Shell — ${host}`;
  $("termPrompt").textContent = `${host}>`;
  if (termLines(host).length === 0) {
    appendTermLine(host, `Terhubung ke ${host} lewat backend (agent SYSTEM).`, "sys");
    appendTermLine(host, "Ketik perintah PowerShell di bawah, Enter untuk menjalankan. Histori sesi ini tersimpan selama halaman dibuka.", "sys");
  }
  paintTranscript(host);
  $("terminalPanel").hidden = false;
  $("terminalPanel").scrollIntoView({ behavior: "smooth", block: "start" });
  setTimeout(() => $("termInput")?.focus(), 80);
}

$("termClose").addEventListener("click", () => { $("terminalPanel").hidden = true; });

$("pcGrid").addEventListener("click", async (e) => {
  const btn = e.target.closest("button[data-action]");
  if (!btn) return;
  const card = btn.closest(".card");
  const host = card?.dataset.host || "";
  const pc = state.pcs.get(host.toLowerCase());
  if (btn.dataset.action === "copyssh" && pc?.sshCommand) {
    try { await navigator.clipboard.writeText(pc.sshCommand); toast("Perintah SSH disalin", pc.sshCommand); }
    catch (_) { toast("Perintah SSH", pc.sshCommand); }
    return;
  }
  if (btn.dataset.action === "uninstall" && pc) {
    if (!confirm(`Hapus agent Shell Remote Admin dari ${host}?\n\nScheduled task, file agent, dan firewall rule akan DIHAPUS dari PC tersebut dan PC hilang dari dashboard. Ini tidak bisa dibatalkan dari jarak jauh.`)) return;
    btn.disabled = true;
    btn.textContent = "Menghapus…";
    try {
      const path = pc.pcId
        ? `/api/pcs/${encodeURIComponent(pc.pcId)}/uninstall`
        : `/api/pcs/by-hostname/${encodeURIComponent(host)}/uninstall`;
      const res = await backendFetch(path, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401) { showLogin("Sesi login berakhir. Silakan login lagi."); return; }
      if (!res.ok) { toast("Gagal menghapus agent", data.error || `HTTP ${res.status}`); return; }
      if (state.term.hostname.toLowerCase() === host.toLowerCase()) $("terminalPanel").hidden = true;
      toast(`Agent ${host} dihapus`, "PC akan hilang dari dashboard dalam beberapa detik.");
    } catch (ex) {
      toast("Gagal menghubungi backend", ex.message);
    }
    return;
  }
  if (btn.dataset.action === "shell" && pc) openTerminal(pc);
});

$("termForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = $("termInput");
  const command = input.value.trim();
  if (!command || state.term.busy) return;
  const host = state.term.hostname;
  const pc = state.pcs.get(host.toLowerCase());
  appendTermLine(host, `${host}> ${command}`, "cmd");
  input.value = "";
  state.term.busy = true;
  $("termInput").disabled = true;
  appendTermLine(host, "…menjalankan…", "meta");
  const started = Date.now();
  try {
    const path = state.term.pcId
      ? `/api/pcs/${encodeURIComponent(state.term.pcId)}/exec`
      : `/api/pcs/by-hostname/${encodeURIComponent(host)}/exec`;
    const res = await backendFetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command }),
    });
    const data = await res.json().catch(() => ({}));
    const lines = termLines(host);
    if (lines.length && lines[lines.length - 1].text === "…menjalankan…") lines.pop();
    if (state.term.hostname === host) paintTranscript(host);
    if (res.status === 401) {
      appendTermLine(host, "Sesi login berakhir. Silakan login lagi.", "err");
      showLogin("Sesi login berakhir. Silakan login lagi.");
      return;
    }
    const out = data.output ?? data.stdout ?? data.result ?? "";
    if (String(out).trim()) appendTermLine(host, String(out).replace(/\s+$/, ""), "");
    const ms = data.durationMs ?? data.ms ?? (Date.now() - started);
    const meta = `[exit ${data.exitCode ?? (res.ok ? 0 : "?")} · ${Math.round(Number(ms) / 100) / 10}s${data.truncated ? " · output dipotong" : ""}${data.timedOut ? " · TIMEOUT" : ""}]`;
    if (!res.ok) appendTermLine(host, `ERROR: ${data.error || `HTTP ${res.status}`}`, "err");
    appendTermLine(host, meta, "meta");
  } catch (ex) {
    const lines = termLines(host);
    if (lines.length && lines[lines.length - 1].text === "…menjalankan…") lines.pop();
    appendTermLine(host, `ERROR: tidak bisa menghubungi backend — ${ex.message}`, "err");
  } finally {
    state.term.busy = false;
    $("termInput").disabled = false;
    $("termInput").focus();
  }
});

// --- script instalasi (dari backend) ------------------------------------------
function renderScript() {
  const base = state.settings.backendUrl;
  const pre = $("installScript");
  const bat = $("batBtn");
  if (!base) {
    pre.textContent = "# Atur alamat backend (server) pada panel Pengaturan di samping,\n# lalu script untuk PC client akan muncul di sini.";
    bat.removeAttribute("href");
    bat.style.opacity = "0.5";
    const lb0 = $("loginBatBtn");
    if (lb0) { lb0.disabled = true; lb0.style.opacity = "0.5"; }
    const ls0 = $("loginSilentBatBtn");
    if (ls0) { ls0.disabled = true; ls0.style.opacity = "0.5"; }
    const bs0 = $("batSilentBtn");
    if (bs0) { bs0.style.opacity = "0.5"; }
    return;
  }
  bat.style.opacity = "1";
  // .bat dibuat LOKAL oleh halaman (Blob) — JANGAN diunduh langsung dari ngrok:
  // browser akan dihadang halaman peringatan ngrok (ERR_NGROK_6024).
  bat.removeAttribute("href");
  const downloadBatVariant = (silent) => (e) => {
    e.preventDefault();
    const dl = silent
      ? `powershell -WindowStyle Hidden -ExecutionPolicy Bypass -Command "Invoke-WebRequest '${base}/install.ps1' -UseBasicParsing -UserAgent 'ShellRemoteAdmin-Installer/2.1' -Headers @{'ngrok-skip-browser-warning'='true'} -OutFile '%TEMP%\\install-remote.ps1'; Start-Process powershell -Verb RunAs -ArgumentList '-WindowStyle Hidden -ExecutionPolicy Bypass -File \\"%TEMP%\\install-remote.ps1\\" -Silent'"`
      : `powershell -ExecutionPolicy Bypass -Command "Invoke-WebRequest '${base}/install.ps1' -UseBasicParsing -UserAgent 'ShellRemoteAdmin-Installer/2.1' -Headers @{'ngrok-skip-browser-warning'='true'} -OutFile '%TEMP%\\install-remote.ps1'; Start-Process powershell -Verb RunAs -ArgumentList '-ExecutionPolicy Bypass -File \\"%TEMP%\\install-remote.ps1\\"' "`;
    const lines = ["@echo off", "title Install Shell Remote Admin Agent", dl];
    const blob = new Blob([lines.join("\r\n") + "\r\n"], { type: "text/plain" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = silent ? "install-silent.bat" : "install-remote.bat";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  };
  bat.onclick = downloadBatVariant(false);
  const loginBat = $("loginBatBtn");
  if (loginBat) { loginBat.onclick = downloadBatVariant(false); loginBat.disabled = false; loginBat.style.opacity = "1"; }
  const batSilent = $("batSilentBtn");
  if (batSilent) { batSilent.removeAttribute("href"); batSilent.onclick = downloadBatVariant(true); batSilent.style.opacity = "1"; }
  const loginSilentBat = $("loginSilentBatBtn");
  if (loginSilentBat) { loginSilentBat.onclick = downloadBatVariant(true); loginSilentBat.disabled = false; loginSilentBat.style.opacity = "1"; }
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
  saveSession(""); // alamat backend berubah -> sesi lama tidak berlaku
  state.pcs.clear();
  state.prevStatus.clear();
  renderGrid();
  renderScript();
  startMqttOnce();
  showLogin("Pengaturan disimpan. Silakan login ke backend.");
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
checkSession().then((ok) => { if (ok) startMqttOnce(); });
