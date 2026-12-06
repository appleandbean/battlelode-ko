// 참가자 화면: 이 휴대폰도 같은 게임을 직접 돌린다(각자 실행). 방장에게 내 버튼 입력을 보내고,
// 방장이 보내는 프레임별 입력 기록대로 게임을 진행한다. 끊기면 자동으로 다시 연결하고, 놓친 프레임부터 이어 받는다.
"use strict";

const J = { code: "", name: "", peer: null, conn: null, seat: null, mask: 0, leaving: false, retry: 0, lastPong: 0, route: "", attempt: 0,
  sid: "",
  q: new InputLog(), qh: 0,   // 받았지만 아직 돌리지 않은 프레임 입력. q의 qh번째 = Game.frame 번 프레임
  hashes: new Map(),          // 프레임 → 방장 상태 요약
  catching: false, asked: 0, desynced: false, loadingState: false, checked: 0, bad: 0 };
const AUTO_KEY = LS + "autojoin";
const qlen = () => J.q.length - J.qh;

function setNet(text, kind) { const n = $("net"); n.textContent = text; n.className = "net " + (kind || ""); }
function showLoading(t) { const l = $("loading"); l.textContent = t; l.classList.toggle("hidden", !t); }

function start(code, name, auto = false) {
  J.code = code; J.name = name;
  J.t0 = performance.now();
  lsSet("name", name);
  history.replaceState(null, "", location.search + "#" + code);
  $("entry").classList.add("hidden");
  $("app").classList.remove("hidden");
  document.body.classList.add("playing");
  if (!auto) enterFullscreen();
  FullscreenKeeper.init();
  WakeLock.init();
  Sound.init().then(() => Sound.setMuted(START_MUTED || lsGet("guestMuted") === "1"));
  connect();
  loadGame();
}

// ───── 게임(각자 실행) ─────
function loadGame() {
  Game.load({
    canvas: $("canvas"),
    onStatus: t => { if (isConnected()) showLoading(t); },
    onError: t => showLoading(t),
    onReady: () => { showLoading(isConnected() ? "방장 게임에 맞추는 중…" : "방장에게 연결하는 중…"); sendReady(); },
  });
}

// 방장에게 "여기까지 돌렸으니 그다음부터 보내 달라"고 알린다(처음·다시 연결·기록이 끊겼을 때)
function sendReady(full = false) {
  if (J.loadingState) { J.readyAfterLoad = true; return; }   // 저장본을 푸는 중 다시 연결됨 → 다 푼 뒤 요청
  if (!Game.ready || !isConnected() || J.seat === null) return;
  J.q = new InputLog(); J.qh = 0; J.hashes.clear();
  J.asked = Date.now();
  try { J.conn.send({ t: "ready", have: Game.started ? Game.frame : 0, sid: Game.started ? J.sid : "", full }); } catch { /* 무시 */ }
}

// 방장과 페이지 버전이 다르면 기록 형식이 달라 같이 할 수 없다.
function checkVersion(hostBuild) {
  if (hostBuild === APP_BUILD) { try { sessionStorage.removeItem(LS + "verReload"); } catch { /* 무시 */ } return true; }
  J.leaving = true;
  try { J.peer && J.peer.destroy(); } catch { /* 무시 */ }
  if (hostBuild > APP_BUILD) {
    let tried = false;
    try { tried = sessionStorage.getItem(LS + "verReload") === String(hostBuild); } catch { /* 무시 */ }
    if (!tried) {
      showLoading("방장이 새 버전이에요. 새 버전으로 다시 불러오는 중…");
      try { sessionStorage.setItem(LS + "verReload", String(hostBuild)); sessionStorage.setItem(AUTO_KEY, J.code); } catch { /* 무시 */ }
      const q = new URLSearchParams(location.search); q.set("r", Date.now().toString(36));
      setTimeout(() => location.replace(location.pathname + "?" + q + "#" + J.code), 600);
    } else {
      stopWith("방장과 페이지 버전이 달라요. 몇 분 뒤 이 페이지를 새로고침해 주세요(새 버전이 퍼지는 중).");
    }
  } else {
    stopWith("방장 휴대폰이 옛 버전이에요. 방장이 페이지를 새로고침한 뒤 다시 들어와 주세요.");
  }
  return false;
}

function checkRom(crc) {
  if (!crc || !Game.romCrc || (crc >>> 0) === Game.romCrc) return true;
  J.leaving = true;
  try { J.peer && J.peer.destroy(); } catch { /* 무시 */ }
  stopWith("방장과 롬 파일이 달라요. 같은 한글판 롬이어야 함께 할 수 있어요.");
  return false;
}

// 처음부터 다시 맞추기: 페이지를 새로 불러와 같은 방에 자동으로 다시 들어간다
function rejoin(why) {
  if (J.desynced) return;
  J.desynced = true;
  // 같은 이유로 계속 되풀이되면(2분 안에 3번) 멈추고 알린다
  let recent = [];
  try { recent = JSON.parse(sessionStorage.getItem(LS + "rejoins") || "[]").filter(t => Date.now() - t < 120000); } catch { /* 무시 */ }
  if (recent.length >= 3) {
    stopWith(why + " 여러 번 다시 맞춰도 계속 어긋나요. 방장과 이 휴대폰 모두 페이지를 새로 열어 주세요.");
    try { sessionStorage.removeItem(LS + "rejoins"); } catch { /* 무시 */ }
    return;
  }
  try { recent.push(Date.now()); sessionStorage.setItem(LS + "rejoins", JSON.stringify(recent)); } catch { /* 무시 */ }
  showLoading(why + " 다시 맞추는 중…");
  try { sessionStorage.setItem(AUTO_KEY, J.code); } catch { /* 무시 */ }
  setTimeout(() => location.reload(), 800);
}

async function onLs(msg) {
  const sid = String(msg.sid || ""), from = msg.from | 0;
  if (!checkRom(msg.crc)) return;
  if (!Game.started) {
    if (msg.state) {
      // 늦게 들어옴: 방장의 상태 저장본에서 출발
      J.loadingState = true;
      let st = new Uint8Array(msg.state);
      try { if (msg.gz) st = await gunzipBytes(st); } catch (e) { console.warn("상태 풀기 실패", e); st = null; }
      J.loadingState = false;
      if (!st || !Game.startFromState(st, from)) { console.warn("상태 저장본을 쓰지 못함 → 처음부터 받기"); return sendReady(true); }
      J.fromState = from;
    } else if (from === 0) {
      Game.start(msg.bram ? new Uint8Array(msg.bram) : null);
    } else return sendReady();
    J.sid = sid;
    J.q = new InputLog(); J.qh = 0;
    for (const [f, h] of J.pendingHashes || []) J.hashes.set(f, h);
    J.pendingHashes = null;
    flushPending();
    if (J.readyAfterLoad) { J.readyAfterLoad = false; J.asked = 0; return sendReady(); }
  } else if (sid !== J.sid) {
    return rejoin("방장이 게임을 새로 켰어요.");
  } else if (from > Game.frame + qlen()) {
    return sendReady();                                 // 이 휴대폰이 아직 돌리지 않은 곳부터라면 다시 요청
  }
  J.asked = 0;   // 같은 판이면 겹치는 부분은 onFrames가 건너뛴다(재요청 응답이 두 번 와도 안전)
}

// 상태 저장본을 푸는 동안(비동기) 도착한 기록은 잠깐 모아 둔다
let pending = [];
function flushPending() { const p = pending; pending = []; for (const m of p) onFrames(m); }

function onFrames(msg) {
  if (J.loadingState) { pending.push(msg); return; }
  if (!Game.started || J.asked && msg.f > Game.frame + qlen()) return;  // 다시 요청한 기록을 기다리는 중
  const m = new Uint8Array(msg.m);
  const n = m.length / 5 | 0;
  const next = Game.frame + qlen();
  if (msg.f > next) return sendReady();               // 중간이 빠짐 → 이어 받기 요청
  const end = msg.f + n;
  if (end <= next) return;                            // 이미 받은 부분(겹친 응답)
  for (const h of msg.h || []) if (h[0] > next && h[0] <= end) J.hashes.set(h[0], h[1] >>> 0);
  J.q.pushBytes(m.subarray((next - msg.f) * 5));
}

function runFrame(present) {
  Game.step(J.q.a, J.qh * 5, present);
  J.qh++;
  if (J.qh > 20000 && J.qh * 2 > J.q.length) { const rest = J.q.slice(J.qh, J.q.length); J.q = new InputLog(); J.q.pushBytes(rest); J.qh = 0; }
  const want = J.hashes.get(Game.frame);
  if (want !== undefined) {
    J.hashes.delete(Game.frame);
    const got = Game.hash();
    J.checked++;
    if (got !== want) {
      J.bad++;
      console.warn("상태 어긋남", Game.frame, got, want);
      try { J.conn && J.conn.send({ t: "desync", f: Game.frame }); } catch { /* 무시 */ }
      rejoin("방장 화면과 어긋났어요.");
    }
  }
}

// 받은 프레임을 돌린다: 평소에는 한 번에 몇 프레임(화면은 마지막만), 많이 밀렸으면 소리를 끄고 빠르게 따라잡는다
function guestLoop() {
  requestAnimationFrame(guestLoop);
  stats();
  if (!Game.started || J.desynced || !qlen()) return;
  if (!J.catching && qlen() > 45) { J.catching = true; Sound.setCatchup(true); }
  if (J.catching) {
    const t0 = performance.now();
    while (qlen() > 1 && performance.now() - t0 < 30) runFrame(false);
    runFrame(true);
    if (qlen() <= 2) { J.catching = false; Sound.setCatchup(false); showLoading(""); if (!J.caughtMs) J.caughtMs = Math.round(performance.now() - J.t0); }
    else showLoading(`방장 게임을 따라잡는 중… ${Math.max(1, Math.ceil(qlen() / 600))}초 남음`);   // 약 600프레임/초로 따라잡음
    return;
  }
  const n = Math.min(qlen(), 4);
  for (let i = 0; i < n; i++) runFrame(i === n - 1);
  if (!J.caughtMs) J.caughtMs = Math.round(performance.now() - J.t0);
  if (!$("loading").classList.contains("hidden") && isConnected()) showLoading("");
}
requestAnimationFrame(guestLoop);

let statT = 0, statF = 0;
function stats() {
  if (!STATS) return;
  const now = performance.now();
  if (now - statT < 500) return;
  const fps = (Game.frame - statF) * 1000 / (now - statT || 1);
  statT = now; statF = Game.frame;
  $("stats").textContent = `프레임 ${Game.frame} · ${fps.toFixed(1)}fps · 대기 ${qlen()} · 대조 ${J.checked}/${J.bad}`;
}

// ───── 연결 ─────
// 시도마다 번호(J.attempt)를 붙이고, 지금 시도의 이벤트만 처리한다(이전 시도·이전 Peer의 늦은 이벤트는 무시).
const CONNECT_TIMEOUT = 40000;  // 한 번의 시도(중개 서버 접속 + 방장까지 길 찾기) 제한. 휴대폰 데이터망은 중계 경로를 찾는 데 오래 걸린다
const NO_ANSWER_TIMEOUT = 12000;  // 방장이 연결 요청에 아무 답도 없을 때(길 찾기 시작 전)
const PONG_TIMEOUT = 9000;     // 연결된 뒤 방장 응답이 이만큼 없으면 끊긴 것으로 본다
const SIGNAL_ERRORS = ["network", "server-error", "socket-error", "socket-closed", "disconnected"];
let reconnectTimer = 0;
const isConnected = () => !!(J.conn && J.conn.open);

function dropPeer() {
  const p = J.peer, c = J.conn;
  J.peer = null; J.conn = null;
  if (c) { try { c.close(); } catch { /* 무시 */ } }
  if (p && !p.destroyed) { try { p.destroy(); } catch { /* 무시 */ } }
}

async function connect() {
  if (J.leaving) return;
  cancelReconnect();
  const my = ++J.attempt;
  J.seat = null;
  showLoading("방장에게 연결하는 중…");
  setNet("연결 중…", "wait");
  dropPeer();
  const opts = await peerOptions();
  if (my !== J.attempt || J.leaving) return;
  let peer;
  try { peer = new Peer(opts); } catch (e) { console.warn("Peer 생성 실패", e); return failAttempt(my, "연결을 준비하지 못했어요."); }
  J.peer = peer;
  const mine = () => my === J.attempt && J.peer === peer && !peer.destroyed;

  const t0 = Date.now();
  const tick = setInterval(() => {
    if (!mine() || isConnected()) return clearInterval(tick);
    const label = J.conn ? iceLabel(J.conn) : "중개 서버 접속 중";
    // 방장이 새로고침하는 중이면 예전 방장 연결로 간 요청에 아무 답이 없다(길 찾기도 시작 안 함 = "준비").
    // 살아 있는 방장은 몇 초 안에 답하므로 12초 동안 답이 없으면 40초를 다 기다리지 않고 다시 시도한다.
    if (J.conn && label === "준비" && Date.now() - t0 > NO_ANSWER_TIMEOUT) {
      clearInterval(tick);
      return failAttempt(my, "방장에게 연결하지 못했어요.");
    }
    if (Date.now() - t0 > CONNECT_TIMEOUT) {
      clearInterval(tick);
      const hint = window.SMW_TURN_OK === false ? " 중계 서버 정보를 받지 못했어요." : J.retry >= 1 ? " 계속 안 되면 방장과 같은 Wi‑Fi에 연결해 보세요." : "";
      return failAttempt(my, `방장 휴대폰까지 연결하지 못했어요(${label}).${hint}`);
    }
    showLoading(`방장에게 연결하는 중… ${Math.round((Date.now() - t0) / 1000)}초 (${label})`);
  }, 1000);

  peer.on("open", () => {
    if (!mine() || J.conn) return;
    let conn = null;
    try { conn = peer.connect(PEER_PREFIX + J.code, { metadata: { kind: "guest" }, reliable: true }); } catch (e) { console.warn("연결 생성 실패", e); }
    if (!conn) return failAttempt(my, "방장에게 연결을 만들지 못했어요.");
    J.conn = conn;
    conn.on("open", () => {
      if (!mine() || J.conn !== conn) { try { conn.close(); } catch { /* 무시 */ } return; }
      J.lastPong = Date.now();
      setNet("연결됨", "ok");
      hideLost();
      conn.send({ t: "hello", cid: myId(), name: J.name, ver: APP_BUILD });
      sendInput();
      setTimeout(() => routeLabel(conn).then(r => { J.route = r; }), 1500);
      setTimeout(() => { if (J.conn === conn && conn.open) J.retry = 0; }, 15000);
    });
    conn.on("data", msg => { if (J.conn === conn) onHostMessage(msg); });
    conn.on("close", () => { if (mine() && J.conn === conn) failAttempt(my, "방장과 연결이 끊겼어요."); });
    conn.on("error", e => {
      console.warn("연결 오류", e && e.type, e);
      if (mine() && J.conn === conn && !conn.open) failAttempt(my, "방장에게 연결하지 못했어요.");
    });
  });
  peer.on("call", call => { try { call.close(); } catch { /* 무시 */ } });
  peer.on("error", err => {
    console.warn("Peer 오류", err.type, err);
    if (!mine()) return;
    if (isConnected()) return;
    if (err.type === "peer-unavailable") return failAttempt(my, "방이 없어요. 방장 화면의 방 코드를 확인해 주세요.");
    if (SIGNAL_ERRORS.includes(err.type)) return;
    failAttempt(my, `연결 오류(${err.type}).`);
  });
  peer.on("disconnected", () => {
    if (!mine()) return;
    setTimeout(() => { if (mine() && peer.disconnected) { try { peer.reconnect(); } catch (e) { console.warn("중개 서버 재접속 실패", e); } } }, 1500);
  });
}

function failAttempt(my, why) {
  if (my !== J.attempt || J.leaving) return;
  const c = J.conn; J.conn = null;
  if (c) { try { c.close(); } catch { /* 무시 */ } }
  setNet("끊김", "bad");
  showLoading(why + " 다시 시도 중…");
  showLost(true);
  reconnectLater();
}

// 끊김·멈춤 안내 아래 단추: 다시 들어가기(같은 방에 바로) / 첫 화면으로
function showLost(retry) {
  $("lostBox").classList.remove("hidden");
  $("rejoinBtn").classList.toggle("hidden", !retry);
}
function hideLost() { $("lostBox").classList.add("hidden"); }
// 더 진행할 수 없는 경우(방이 가득 참·버전·롬이 다름·계속 어긋남): 첫 화면으로만
function stopWith(why) { showLoading(why); showLost(false); }

function cancelReconnect() { if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = 0; } }
function iceLabel(conn) {
  const pc = conn && conn.peerConnection;
  const st = pc ? pc.iceConnectionState : "준비";
  return { new: "준비", checking: "길 찾는 중", connected: "연결됨", completed: "연결됨", disconnected: "불안정", failed: "실패", closed: "닫힘" }[st] || st;
}
async function routeLabel(conn) {
  try {
    const stats = await conn.peerConnection.getStats();
    let pair = null; const cands = new Map();
    stats.forEach(r => { if (r.type === "candidate-pair" && r.nominated && r.state === "succeeded") pair = r; if (r.type === "local-candidate" || r.type === "remote-candidate") cands.set(r.id, r); });
    if (!pair) return "";
    const l = cands.get(pair.localCandidateId), r = cands.get(pair.remoteCandidateId);
    return (l && l.candidateType === "relay") || (r && r.candidateType === "relay") ? "중계" : "직접";
  } catch { return ""; }
}
function reconnectLater() {
  if (J.leaving || reconnectTimer) return;
  setNet("다시 연결 중…", "wait");
  const wait = Math.min(1000 * Math.pow(1.6, J.retry++), 8000);
  reconnectTimer = setTimeout(() => { reconnectTimer = 0; connect(); }, wait);
}

// 연결 감시: 방장 응답이 끊기면 다시 연결, 기록 요청에 답이 없으면 다시 요청
setInterval(() => {
  if (J.leaving || !isConnected()) return;
  if (Date.now() - J.lastPong > PONG_TIMEOUT) return failAttempt(J.attempt, "방장 응답이 없어요(방장 화면이 꺼졌을 수 있어요).");
  if (J.asked && !J.waiting && Date.now() - J.asked > 10000) sendReady();
}, 2000);

function onHostMessage(msg) {
  if (!msg || typeof msg !== "object") return;
  J.lastPong = Date.now();   // 긴 기록을 받는 동안 pong이 뒤로 밀려도 끊긴 것으로 보지 않는다
  if (msg.t === "ls") { J.waiting = false; return void onLs(msg); }
  if (msg.t === "fr") return onFrames(msg);
  if (msg.t === "wait") { J.waiting = true; showLoading("방장이 '게임 시작'을 누르기를 기다리는 중…"); return; }
  if (msg.t === "seat") {
    if (!checkVersion(msg.ver | 0)) return;
    if (!checkRom(msg.crc)) return;
    J.seat = msg.slot;
    if (Game.ready) { showLoading("방장 게임에 맞추는 중…"); sendReady(); }
    else showLoading("게임 파일 받는 중…");
    const b = $("seatBadge");
    if (msg.slot >= 0) {
      b.textContent = `${msg.slot + 1}P`;
      b.style.setProperty("--c", PLAYER_COLORS[msg.slot]);
      b.classList.add("on");
      pad.setEnabled(true);
      toast(`${msg.slot + 1}P로 들어왔어요. 대전 모드 화면에서 방장이 ${msg.slot + 1}P를 MAN으로 바꾸면 움직일 수 있어요`, 5000);
    } else {
      b.textContent = "관전";
      b.classList.remove("on");
      pad.setEnabled(false);
      toast("자리가 차서 관전으로 들어왔어요");
    }
  } else if (msg.t === "full") {
    J.leaving = true;
    stopWith("방이 가득 찼어요(참가 4명 + 관전 3명).");
  } else if (msg.t === "roster") {
    const box = $("roster");
    box.innerHTML = "";
    const by = new Map((msg.list || []).map(x => [x.slot, x.name]));
    for (let i = 0; i < MAXP; i++) {
      const chip = document.createElement("span");
      chip.className = "chip" + (by.has(i) ? " on" : "");
      chip.style.setProperty("--c", PLAYER_COLORS[i]);
      chip.textContent = `${i + 1}P` + (by.has(i) ? " " + by.get(i) : "");
      box.appendChild(chip);
    }
  } else if (msg.t === "pong") {
    J.lastPong = Date.now();
    const rtt = Math.round(performance.now() - msg.ts);
    J.rtt = rtt;
    const seat = J.seat === null ? "" : J.seat >= 0 ? `${J.seat + 1}P · ` : "관전 · ";
    setNet(`${seat}${rtt}ms${J.route ? " · " + J.route : ""}`, rtt < 80 ? "ok" : rtt < 160 ? "wait" : "bad");
  }
}

function sendInput() {
  try { if (J.conn && J.conn.open) J.conn.send({ t: "in", m: J.mask }); } catch { /* 무시 */ }
}
setInterval(sendInput, 250);
setInterval(() => { try { if (J.conn && J.conn.open) J.conn.send({ t: "ping", ts: performance.now() }); } catch { /* 무시 */ } }, 2000);

const pad = createPad({ root: $("pad"), keyboard: true, onChange: m => { J.mask = m; sendInput(); } });

// 화면 조작
document.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => b.closest(".sheet").classList.add("hidden")));
$("menuBtn").addEventListener("click", () => $("menuSheet").classList.remove("hidden"));
$("fsBtn").addEventListener("click", toggleFullscreen);
$("soundBtn").addEventListener("click", () => {
  Sound.setMuted(!Sound.muted);
  lsSet("guestMuted", Sound.muted ? "1" : "0");
  $("soundBtn").textContent = Sound.muted ? "🔇" : "🔊";
  toast(Sound.muted ? "이 휴대폰 소리 끔" : "이 휴대폰 소리 켬");
});
if (START_MUTED || lsGet("guestMuted") === "1") Sound.setMuted(true);
$("soundBtn").textContent = Sound.muted ? "🔇" : "🔊";
$("resyncBtn").addEventListener("click", () => {
  $("menuSheet").classList.add("hidden");
  rejoin("요청에 따라");
});
$("leaveBtn").addEventListener("click", () => {
  J.leaving = true;
  try { J.peer && J.peer.destroy(); } catch { /* 무시 */ }
  location.href = "index.html";
});
Vibe.bind($("vibeRow"), $("vibeChk"));
mountInstall($("menuInst"));
$("rejoinBtn").addEventListener("click", () => {
  // 같은 방에 바로 다시 들어간다(페이지를 새로 불러 처음부터 맞춘다)
  J.leaving = true;
  try { sessionStorage.setItem(AUTO_KEY, J.code); } catch { /* 무시 */ }
  location.reload();
});
$("homeBtn").addEventListener("click", () => {
  J.leaving = true;
  try { J.peer && J.peer.destroy(); } catch { /* 무시 */ }
  location.href = "index.html";
});
if (STATS) $("stats").classList.remove("hidden");

// 시작: 주소의 #코드가 있으면 이름만 받고 바로
$("nameInput").value = lsGet("name", "");
const preset = normalizeCode(location.hash.slice(1));
if (preset) $("codeInput").value = preset;
$("joinForm").addEventListener("submit", e => {
  e.preventDefault();
  const code = normalizeCode($("codeInput").value);
  if (code.length < 4) { toast("방 코드 4글자를 넣어 주세요"); return; }
  start(code, ($("nameInput").value || "친구").trim().slice(0, 12));
});
// 어긋나서 새로 불러온 경우: 같은 방에 바로 다시 들어간다
(() => {
  let auto = null;
  try { auto = sessionStorage.getItem(AUTO_KEY); sessionStorage.removeItem(AUTO_KEY); } catch { /* 무시 */ }
  if (auto && preset === auto) start(auto, ($("nameInput").value || "친구").trim().slice(0, 12), true);
})();
$("verText").textContent = APP_VERSION_TEXT;
window.__join = J;
