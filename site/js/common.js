// 배틀 로드 러너 모바일 — 공통 코드(슈퍼 마리오 워 모바일 common.js를 PC엔진 5인용으로 고침)
"use strict";

// 패드 비트 = PC엔진 패드(웹어셈블리 blr_frame 인자와 같음)
const PB = { I: 0, II: 1, SELECT: 2, RUN: 3, UP: 4, RIGHT: 5, DOWN: 6, LEFT: 7 };
const MAXP = 5;   // 멀티탭 5인
const PLAYER_COLORS = ["#f5f5f5", "#3d7bff", "#ff4d4d", "#3ddc5a", "#9a9aa8"]; // 게임 속 P1~P5 캐릭터 색(흰·파랑·빨강·초록·회색)

// 페이지 버전(정수, 올릴 때마다 1씩). 방장과 참가자가 다르면 참가자가 알아서 새로 불러온다.
const APP_BUILD = 2;
const APP_VERSION_TEXT = "2026-12-07 #" + APP_BUILD + " (각자 실행)";
// 게임 파일(blr.js·blr.wasm·blr.pce) 버전: 다시 빌드하면 바꾼다(휴대폰에 남은 옛 파일을 쓰지 않게)
const GAME_BUILD = "c1";
const ROM_CRC = 0x37FB6766;   // 한글판 롬 CRC32

const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // 헷갈리는 0/O, 1/I/L 제외
const PEER_PREFIX = "blrko-v1-";
const LS = "blrko.";          // localStorage 이름 앞머리

const $ = id => document.getElementById(id);
const STATS = /[?&]stats=1/.test(location.search);
const START_MUTED = /[?&]mute=1/.test(location.search);   // 시험용: 처음부터 소리 끔(🔇). 이 휴대폰 설정에는 저장하지 않는다

function lsGet(k, d = null) { try { const v = localStorage.getItem(LS + k); return v === null ? d : v; } catch { return d; } }
function lsSet(k, v) { try { localStorage.setItem(LS + k, v); } catch { /* 무시 */ } }

const Vibe = {
  supported: typeof navigator !== "undefined" && typeof navigator.vibrate === "function",
  get() { return lsGet("vibe") === "1"; },
  set(on) { lsSet("vibe", on ? "1" : "0"); },
  buzz(ms = 8) { if (this.supported && this.get()) { try { navigator.vibrate(ms); } catch { /* 무시 */ } } },
  // 메뉴의 진동 켜기/끄기(휴대폰마다 저장). 진동이 없는 기기는 항목을 숨긴다
  bind(row, chk) {
    if (!this.supported) { if (row) row.classList.add("hidden"); return; }
    chk.checked = this.get();
    chk.addEventListener("change", () => { this.set(chk.checked); this.buzz(30); });
  },
};

// 연결 설정: 처음 서로를 찾을 때만 PeerJS 공개 중개 서버, STUN 공개 서버, TURN 은 js/turn.js
const STUN_SERVERS = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"] }];
let iceCache = null;

function normalizeIce(list) {
  const out = [];
  for (const s of Array.isArray(list) ? list : list ? [list] : []) {
    if (!s || !s.urls) continue;
    const urls = (Array.isArray(s.urls) ? s.urls : [s.urls])
      .filter(u => typeof u === "string" && /^(stun|turns?):/i.test(u) && !/:53(\?|$)/.test(u));
    if (!urls.length) continue;
    const e = { urls };
    if (s.username) e.username = String(s.username);
    if (s.credential) e.credential = String(s.credential);
    out.push(e);
  }
  return out;
}

// TURN 항목이 실제로 쓸 수 있는지: turn(s): 주소 + 사용자명 + 비밀번호가 모두 있어야 한다
const usableTurn = s => [].concat(s.urls).some(u => /^turns?:/i.test(u)) && !!s.username && !!s.credential;

async function turnServers() {
  if (iceCache && iceCache.until > Date.now()) return iceCache.servers;
  let servers = normalizeIce(window.SMW_TURN).filter(s => !/^turns?:/i.test([].concat(s.urls)[0]) || usableTurn(s));
  const url = window.SMW_TURN_URL;
  if (url) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 8000);
    try {
      const r = await fetch(url, { signal: ctl.signal, cache: "no-store" });
      if (r.ok) {
        const j = await r.json();
        const got = normalizeIce(j && j.iceServers !== undefined ? j.iceServers : j);
        servers = servers.concat(got.filter(s => !/^turns?:/i.test([].concat(s.urls)[0]) || usableTurn(s)));
      }
    } catch (e) { console.warn("TURN 설정을 받지 못함", e); }
    clearTimeout(timer);
  }
  const ok = servers.some(usableTurn);
  iceCache = ok ? { servers, until: Date.now() + 30 * 60e3 } : null;
  window.SMW_TURN_OK = ok;
  return servers;
}

async function peerOptions() {
  const servers = await turnServers();
  const config = { iceServers: STUN_SERVERS.concat(servers), sdpSemantics: "unified-plan" };
  // 시험용: 주소에 ?relay=1 → 직접 연결을 막고 중계(TURN)만 쓴다(휴대폰 데이터망 흉내)
  if (/[?&]relay=1/.test(location.search)) config.iceTransportPolicy = "relay";
  return { debug: 1, config };
}

function randomCode(n = 4) {
  const a = new Uint32Array(n);
  crypto.getRandomValues(a);
  let s = "";
  for (let i = 0; i < n; i++) s += CODE_CHARS[a[i] % CODE_CHARS.length];
  return s;
}
function randomId(n = 12) {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return Array.from(a, b => b.toString(16).padStart(2, "0")).join("");
}
function normalizeCode(s) { return String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8); }
function baseUrl() { return location.origin + location.pathname.replace(/[^/]*$/, ""); }
function joinUrl(code) { return baseUrl() + "join.html#" + code; }

function myId() {
  // 시험용: 주소에 ?cid=… 를 붙이면 같은 브라우저의 탭끼리도 다른 휴대폰처럼 보인다
  const m = /[?&]cid=([\w-]{1,40})/.exec(location.search);
  if (m) return m[1];
  let id = lsGet("cid");
  if (!id) { try { id = sessionStorage.getItem(LS + "cid"); } catch { /* 무시 */ } }
  if (!id) id = myId.mem;
  if (!id) { id = randomId(); lsSet("cid", id); try { sessionStorage.setItem(LS + "cid", id); } catch { /* 무시 */ } }
  myId.mem = id;
  return id;
}

const WakeLock = {
  lock: null,
  async on() {
    try { if ("wakeLock" in navigator && document.visibilityState === "visible") this.lock = await navigator.wakeLock.request("screen"); }
    catch { /* 미지원·거부 시 무시 */ }
  },
  init() {
    this.on();
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") this.on(); });
  },
};

function fullscreenSupported() { return !!(document.fullscreenEnabled || document.webkitFullscreenEnabled); }
function isFullscreen() { return !!(document.fullscreenElement || document.webkitFullscreenElement); }
async function enterFullscreen() {
  if (!fullscreenSupported() || isFullscreen()) return;
  const el = document.documentElement;
  try {
    if (el.requestFullscreen) await el.requestFullscreen({ navigationUI: "hide" });
    else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen();
  } catch { /* 무시 */ }
  try { if (screen.orientation && screen.orientation.lock) await screen.orientation.lock("landscape"); } catch { /* 무시 */ }
}
function toggleFullscreen() {
  if (!isFullscreen()) { FullscreenKeeper.userLeft = false; return enterFullscreen(); }
  FullscreenKeeper.userLeft = true;   // 직접 끈 경우에는 다시 켜지 않는다
  if (document.exitFullscreen) document.exitFullscreen().catch(() => {});
  else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
}
// 홈 화면에 추가해서 연 경우(주소창이 원래 없음)
function isStandalone() {
  try { return matchMedia("(display-mode: fullscreen)").matches || matchMedia("(display-mode: standalone)").matches || navigator.standalone === true; }
  catch { return false; }
}

// 게임 중 전체 화면 유지: 브라우저는 '화면을 만진 순간'에만 전체 화면을 허락한다(게임패드 버튼은 해당 안 됨).
// → 전체 화면이 아니면 게임 화면을 만질 때 다시 켜고, 패드만 쓰는 사람을 위해 화면 위에 안내 단추를 띄운다.
const FullscreenKeeper = {
  userLeft: false,
  init() {
    if (!fullscreenSupported() || isStandalone() || this.btn) return;
    const btn = this.btn = document.createElement("button");
    btn.type = "button"; btn.id = "fsHint"; btn.className = "fs-hint hidden";
    btn.textContent = "⛶ 여기를 눌러 전체 화면(주소창 숨기기)";
    btn.addEventListener("click", () => { this.userLeft = false; enterFullscreen(); });
    document.body.appendChild(btn);
    const playing = () => document.body.classList.contains("playing") && !document.querySelector(".sheet:not(.hidden)");
    const update = () => btn.classList.toggle("hidden", isFullscreen() || this.userLeft || !playing());
    document.addEventListener("fullscreenchange", update);
    document.addEventListener("webkitfullscreenchange", update);
    window.addEventListener("pointerup", e => {
      if (this.userLeft || isFullscreen() || !playing()) return;
      if (e.target.closest && e.target.closest(".tb, .sheet, #fsHint")) return;
      enterFullscreen();
    }, true);
    setInterval(update, 1000);
    update();
  },
};

function toast(msg, ms = 2200) {
  let t = $("toast");
  if (!t) { t = document.createElement("div"); t.id = "toast"; document.body.appendChild(t); }
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove("show"), ms);
}

function qrSvg(text, cell = 6) {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({ cellSize: cell, margin: 2, scalable: true });
}

function crc32(bytes) {
  let c, crc = 0xffffffff;
  const t = crc32.t || (crc32.t = Array.from({ length: 256 }, (_, n) => { c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; }));
  for (let i = 0; i < bytes.length; i++) crc = t[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// 바이트 압축(가능한 브라우저에서만). 따라잡기용 상태 저장본(약 80KB)을 줄여 보낸다
async function gzipBytes(u8) {
  if (typeof CompressionStream === "undefined") return null;
  try { return new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer()); }
  catch { return null; }
}
async function gunzipBytes(u8) {
  return new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
}
const b64 = u8 => { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
