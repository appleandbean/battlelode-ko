// 방장(또는 혼자 하기) 화면: 이 휴대폰에서 게임을 돌리고, 방을 열어 프레임마다 모든 플레이어(1P~5P)의 버튼 입력을 친구들에게 보낸다.
// 친구 휴대폰도 같은 게임을 직접 돌리며 이 기록대로 진행한다(각자 실행). 영상은 보내지 않는다.
// 혼자 하기(host.html?solo=1): 방을 열지 않고 백업 메모리(세이브)를 이 휴대폰에 기억한다.
"use strict";

const SOLO = /[?&]solo=1/.test(location.search);

// ───────── 1. 상태 ─────────
const S = {
  peer: null, code: null,
  slots: [{ host: true, name: "방장" }, null, null, null, null],
  masks: [0, 0, 0, 0, 0],      // 친구들의 지금 버튼(다음 프레임에 들어감)
  latch: [0, 0, 0, 0, 0],      // 지난 프레임 이후 한 번이라도 눌린 버튼(프레임 사이의 짧은 탭도 한 프레임은 들어가게)
  spectators: new Map(),
  reserved: new Map(),         // cid → { slot, until } 잠깐 끊긴 친구 자리 맡아 두기
  log: new InputLog(),         // 프레임별 입력(5바이트)
  hashes: new Map(),           // 프레임 → 상태 요약
  snaps: [],                   // 따라잡기용 상태 저장본 [{ f, raw, gz }]
  sid: "",                     // 이번 판 번호(방장이 게임을 새로 켜면 바뀜)
  bram0: null,                 // 출발 때 백업 메모리
  muted: START_MUTED || lsGet("hostMuted") === "1",
};
const MAX_SPECTATORS = 3;
const INPUT_TIMEOUT = 1200;
let hostPadMask = 0, hostLatch = 0;

// ───────── 2. 게임 진행(PC엔진 59.82프레임/초) ─────────
function savedBram() { const s = lsGet("bram"); try { return s ? unb64(s) : null; } catch { return null; } }

function startGame() {
  if (Game.started) return;
  S.sid = randomId(6);
  Game.start(savedBram());          // 내 백업 메모리(세이브)로 켠다. 친구들도 같은 내용으로 켠다
  S.bram0 = Game.bram();
  lastBram = b64(S.bram0);
  $("loading").classList.add("hidden");
  $("lobbyStart") && ($("lobbyStart").disabled = true);
  $("inviteSheet").classList.add("hidden");
  updateLobby();
  for (const g of allGuests()) if (g.wantSync) syncGuest(g, g.wantSync.have, g.wantSync.sid, g.wantSync.full);
  if (!SOLO) toast("대전 모드 화면에서 ←→로 칸을 고르고 ↑↓로 친구 자리를 MAN(사람)으로 바꿔 주세요", 7000);
  requestAnimationFrame(hostLoop);
}

const frameIn = new Uint8Array(MAXP);
let last = 0, acc = 0, lastBram = "";
function hostLoop(now) {
  requestAnimationFrame(hostLoop);
  if (!last) last = now - FRAME_MS;
  acc += now - last;
  last = now;
  if (acc > FRAME_MS * 6) acc = FRAME_MS * 6;  // 화면이 멈췄다 돌아온 경우 따라잡기 상한
  if (acc < FRAME_MS) return;
  const f0 = Game.frame, hs = [];
  while (acc >= FRAME_MS) {
    acc -= FRAME_MS;
    frameIn[0] = hostPadMask | hostLatch;
    for (let i = 1; i < MAXP; i++) frameIn[i] = S.masks[i] | S.latch[i];
    hostLatch = 0; S.latch.fill(0);
    S.log.push5(frameIn);
    Game.step(S.log.a, (S.log.n - 1) * 5, acc < FRAME_MS);
    if (Game.frame % HASH_EVERY === 0 && !SOLO) {
      const h = Game.hash();
      S.hashes.set(Game.frame, h);
      hs.push([Game.frame, h]);
    }
    if (Game.frame % SNAP_EVERY === 0 && !SOLO) makeSnap();
    if (Game.frame % 120 === 0) keepBram();
  }
  if (SOLO) return stats();
  const msg = { t: "fr", f: f0, m: S.log.slice(f0, Game.frame) };
  if (hs.length) msg.h = hs;
  for (const g of allGuests()) if (g.synced) send(g, msg);
  stats();
}

// 백업 메모리가 바뀌면(파일 저장·에디트 맵 저장 등) 이 휴대폰에 기억한다
function keepBram() {
  const s = b64(Game.bram());
  if (s !== lastBram) { lastBram = s; lsSet("bram", s); }
}

function makeSnap() {
  const snap = { f: Game.frame, raw: Game.saveState(), gz: null };
  S.snaps.push(snap);
  if (S.snaps.length > 2) S.snaps.shift();
  gzipBytes(snap.raw).then(z => { snap.gz = z; });
}

// 친구가 준비되면(게임 파일을 다 받음) 지금까지의 기록을 보낸다.
//  - 같은 판을 이미 돌리던 친구(다시 연결): 돌린 데 다음부터
//  - 처음 온 친구: 가장 가까운 상태 저장본 + 그 뒤 기록(없으면 처음부터 기록 전부). 친구 휴대폰은 이를 빠르게 돌려 따라온다
function syncGuest(g, have, sid, full) {
  if (!Game.started) { g.wantSync = { have, sid, full }; send(g, { t: "wait" }); return; }
  g.wantSync = null;
  let from = 0;
  const ls = { t: "ls", sid: S.sid, crc: Game.romCrc };
  if (sid === S.sid && have > 0 && have <= S.log.length) {
    from = have;
  } else {
    const snap = !full && [...S.snaps].reverse().find(s => s.f <= S.log.length);
    if (snap) { from = snap.f; ls.state = snap.gz || snap.raw; ls.gz = !!snap.gz; }
    else ls.bram = S.bram0;
  }
  ls.from = from;
  send(g, ls);
  for (let f = from; f < S.log.length; f += CHUNK) {
    const n = Math.min(CHUNK, S.log.length - f);
    const msg = { t: "fr", f, m: S.log.slice(f, f + n) };
    const hs = [];
    for (let k = Math.ceil((f + 1) / HASH_EVERY) * HASH_EVERY; k <= f + n; k += HASH_EVERY) if (S.hashes.has(k)) hs.push([k, S.hashes.get(k)]);
    if (hs.length) msg.h = hs;
    send(g, msg);
  }
  g.synced = true;
}

// ───────── 3. 방(P2P) ─────────
function allGuests() {
  return [...S.slots.slice(1).filter(Boolean), ...S.spectators.values()].filter(g => g.conn && g.connected);
}
function setNet(text, kind) { const n = $("net"); n.textContent = text; n.className = "net " + (kind || ""); }

function openRoom() {
  let code = sessionStorage.getItem(LS + "roomCode") || randomCode();
  let retries = sessionStorage.getItem(LS + "roomCode") ? 6 : 0;
  const tryOpen = async () => {
    S.code = code;
    setNet("방 여는 중…", "wait");
    const peer = new Peer(PEER_PREFIX + code, await peerOptions());
    S.peer = peer;
    let opened = false;
    peer.on("open", () => {
      opened = true;
      sessionStorage.setItem(LS + "roomCode", code);
      $("roomCode").textContent = code;
      $("inviteCode").textContent = code;
      $("qrBox").innerHTML = qrSvg(joinUrl(code));
      updateLobby();
    });
    peer.on("connection", onGuestConnection);
    if (!window.SMW_TURN_OK) {
      const refresh = setInterval(async () => {
        if (S.peer !== peer || peer.destroyed) return clearInterval(refresh);
        const servers = await turnServers();
        if (window.SMW_TURN_OK && peer.options && peer.options.config) {
          peer.options.config.iceServers = STUN_SERVERS.concat(servers);
          clearInterval(refresh);
        }
      }, 30000);
    }
    // 중개 서버 재접속 예약은 하나만 둔다(disconnected와 unavailable-id가 겹쳐도 reconnect를 두 번 부르지 않게)
    let rcTimer = 0;
    const scheduleReconnect = (delay, replace = false) => {
      if (rcTimer && !replace) return;
      clearTimeout(rcTimer);
      rcTimer = setTimeout(() => {
        rcTimer = 0;
        if (S.peer !== peer || peer.destroyed || !peer.disconnected) return;
        try { peer.reconnect(); } catch (e) { console.warn("중개 서버 재접속 실패", e); scheduleReconnect(5000); }
      }, delay);
    };
    peer.on("disconnected", () => {
      setNet("중개 서버 다시 연결 중…", "wait");
      scheduleReconnect(1500);
    });
    peer.on("error", err => {
      console.warn("Peer 오류", err.type, err);
      if (err.type === "unavailable-id" && opened) {
        // 중개 서버에 다시 붙는 중: 서버가 예전 연결을 아직 기억하는 것뿐이다(같은 방으로 조금 뒤 다시 붙는다)
        setNet("중개 서버 다시 연결 중…", "wait");
        scheduleReconnect(4000, true);
      } else if (err.type === "unavailable-id") {
        peer.destroy();
        if (retries-- > 0) { setTimeout(tryOpen, 2000); return; }
        code = randomCode();
        sessionStorage.removeItem(LS + "roomCode");
        setTimeout(tryOpen, 300);
      } else if (["network", "server-error", "socket-error", "socket-closed"].includes(err.type)) {
        setNet("인터넷 연결을 확인해 주세요", "bad");
      }
    });
  };
  tryOpen();
}

function onGuestConnection(conn) {
  const g = { conn, name: "친구", cid: null, connected: false, gone: false, slot: -1, lastIn: 0, synced: false, wantSync: null };
  conn.on("open", () => { g.connected = true; });
  // 휴대폰 데이터망은 연결에 시간이 걸린다(참가자는 40초까지 기다림)
  setTimeout(() => { if (!g.cid && !g.gone) { try { conn.close(); } catch { /* 무시 */ } onGuestGone(g); } }, 45000);
  conn.on("data", msg => onGuestMessage(g, msg));
  conn.on("close", () => onGuestGone(g));
  conn.on("error", () => onGuestGone(g));
}

function seatFor(cid) {
  const r = S.reserved.get(cid);
  if (r && r.until > Date.now() && !S.slots[r.slot]) return r.slot;
  for (let i = 1; i < MAXP; i++) {
    if (S.slots[i]) continue;
    const held = [...S.reserved.entries()].some(([c, v]) => c !== cid && v.slot === i && v.until > Date.now());
    if (!held) return i;
  }
  return -1;
}

function onGuestMessage(g, msg) {
  if (!msg || typeof msg !== "object") return;
  switch (msg.t) {
    case "hello": {
      g.cid = String(msg.cid || randomId()).slice(0, 40);
      g.name = String(msg.name || "친구").slice(0, 12);
      if ((msg.ver | 0) > APP_BUILD) toast(`${g.name} 님 휴대폰이 더 새 버전이에요. 이 휴대폰 페이지를 새로고침해 주세요`, 6000);
      // 같은 휴대폰이 다시 들어왔으면 예전 연결을 정리한다
      for (let i = 1; i < MAXP; i++) {
        const o = S.slots[i];
        if (o && o !== g && o.cid === g.cid) {
          o.replaced = true; try { o.conn.close(); } catch { /* 무시 */ } clearSlot(i);
          S.reserved.set(g.cid, { slot: i, until: Date.now() + 60_000 });   // 같은 자리로 돌려보낸다
        }
      }
      for (const [k, o] of S.spectators) if (o !== g && o.cid === g.cid) { o.replaced = true; S.spectators.delete(k); try { o.conn.close(); } catch { /* 무시 */ } }
      const slot = seatFor(g.cid);
      if (slot > 0) {
        S.slots[slot] = g; g.slot = slot;
        S.reserved.delete(g.cid);
        send(g, { t: "seat", slot, ver: APP_BUILD, crc: Game.romCrc });
        toast(`${g.name} 님이 ${slot + 1}P로 들어왔어요`);
      } else if (S.spectators.size < MAX_SPECTATORS) {
        S.spectators.set(g.conn.peer, g);
        send(g, { t: "seat", slot: -1, ver: APP_BUILD, crc: Game.romCrc });
        toast(`${g.name} 님이 관전으로 들어왔어요`);
      } else {
        send(g, { t: "full" });
        setTimeout(() => { try { g.conn.close(); } catch { /* 무시 */ } }, 500);
        return;
      }
      pushRoster();
      break;
    }
    case "ready":   // 친구 게임이 준비됨(또는 다시 연결됨/기록이 끊겨 다시 요청): have = 친구가 이미 돌린 프레임 수
      if (g.cid) syncGuest(g, Math.max(0, msg.have | 0), String(msg.sid || ""), !!msg.full);
      break;
    case "in":
      if (g.slot > 0 && S.slots[g.slot] === g) { g.lastIn = Date.now(); S.masks[g.slot] = (msg.m | 0) & 0xff; S.latch[g.slot] |= S.masks[g.slot]; }
      break;
    case "ping":
      send(g, { t: "pong", ts: msg.ts });
      break;
    case "desync":
      console.warn(`${g.name} 님 화면이 어긋남(프레임 ${msg.f})`);
      toast(`${g.name} 님 화면이 어긋나 다시 맞추는 중이에요`, 4000);
      break;
  }
}

function clearSlot(i) {
  S.masks[i] = 0;
  S.latch[i] = 0;
  S.slots[i] = null;
}

function onGuestGone(g) {
  if (g.gone) return;
  g.gone = true;
  g.connected = false;
  if (g.slot > 0 && S.slots[g.slot] === g) {
    clearSlot(g.slot);
    if (!g.replaced && g.cid) S.reserved.set(g.cid, { slot: g.slot, until: Date.now() + 60_000 });
    if (!g.replaced) toast(`${g.name} 님(${g.slot + 1}P) 연결이 끊겼어요. 60초 동안 자리를 맡아 둡니다`);
  }
  if (g.conn && S.spectators.get(g.conn.peer) === g) S.spectators.delete(g.conn.peer);
  pushRoster();
}

function send(g, msg) { try { if (g.conn && g.conn.open) g.conn.send(msg); } catch (e) { console.warn("보내기 실패", e); } }

function rosterChips(box, bySlot, spect) {
  box.innerHTML = "";
  for (let i = 0; i < MAXP; i++) {
    const chip = document.createElement("span");
    chip.className = "chip" + (bySlot.has(i) ? " on" : "");
    chip.style.setProperty("--c", PLAYER_COLORS[i]);
    chip.textContent = `${i + 1}P` + (bySlot.has(i) ? " " + bySlot.get(i) : "");
    box.appendChild(chip);
  }
  if (spect) {
    const sp = document.createElement("span");
    sp.className = "chip";
    sp.textContent = `관전 ${spect}`;
    box.appendChild(sp);
  }
}
// 방장이 페이지를 새로 고쳐도 친구들이 같은 자리(2P~5P)로 돌아오게 자리 배정을 잠깐 기억한다
function saveSeats() {
  const seats = {};
  for (let i = 1; i < MAXP; i++) if (S.slots[i] && S.slots[i].cid) seats[S.slots[i].cid] = i;
  for (const [cid, r] of S.reserved) if (r.until > Date.now() && !(cid in seats)) seats[cid] = r.slot;
  try { sessionStorage.setItem(LS + "seats", JSON.stringify({ t: Date.now(), seats })); } catch { /* 무시 */ }
}
(() => {
  try {
    const j = JSON.parse(sessionStorage.getItem(LS + "seats") || "null");
    if (j && Date.now() - j.t < 10 * 60e3) for (const [cid, slot] of Object.entries(j.seats)) S.reserved.set(cid, { slot, until: Date.now() + 60_000 });
  } catch { /* 무시 */ }
})();
function pushRoster() {
  if (!SOLO) saveSeats();
  const list = S.slots.map((s, i) => s ? { slot: i, name: s.name } : null).filter(Boolean);
  const by = new Map(list.map(x => [x.slot, x.name]));
  rosterChips($("roster"), by, S.spectators.size);
  if ($("lobbyRoster")) rosterChips($("lobbyRoster"), by, S.spectators.size);
  updateLobby();
  for (const g of allGuests()) send(g, { t: "roster", list, spect: S.spectators.size });
}

// 대기 화면 문구와 방 표시(스파이×4와 같음)
function updateLobby() {
  if (SOLO) return;
  const n = S.slots.filter(Boolean).length + S.spectators.size;
  if (Game.started) {
    $("lobbyClose").textContent = "닫기";
    $("lobbyNote").textContent = "게임 중에 들어온 친구는 지금 장면부터 따라와요(조금 걸려요).";
    $("lobbyStart").classList.add("hidden");
  }
  // 중개 서버에 붙어 있을 때만 방 표시(재연결 중·오류 문구는 openRoom이 둔 것을 그대로)
  if (!S.peer || !S.peer.open) return;
  if (!Game.started) setNet(`방 ${S.code} · 시작 대기`, "wait");
  else setNet(`방 ${S.code} · ${n}명`, "ok");
}

// 친구 입력이 끊기면(신호 없음) 버튼을 모두 뗀 것으로 처리
setInterval(() => {
  const now = Date.now();
  for (let i = 1; i < MAXP; i++) {
    const g = S.slots[i];
    if (g && S.masks[i] && now - g.lastIn > INPUT_TIMEOUT) S.masks[i] = 0;
  }
}, 300);

// ───────── 4. 측정 표시(?stats=1) ─────────
let statT = 0, statF = 0, fps = 0;
function stats() {
  if (!STATS) return;
  const now = performance.now();
  if (now - statT < 500) return;
  fps = (Game.frame - statF) * 1000 / (now - statT || 1);
  statT = now; statF = Game.frame;
  $("stats").textContent = `프레임 ${Game.frame} · ${fps.toFixed(1)}fps · 해시 ${(S.hashes.get(Math.floor(Game.frame / HASH_EVERY) * HASH_EVERY) || 0).toString(16)} · 친구 ${allGuests().length}`;
}

// ───────── 5. 화면 조작 ─────────
function openSheet(id) { $(id).classList.remove("hidden"); }
document.querySelectorAll("[data-close]").forEach(b => b.addEventListener("click", () => b.closest(".sheet").classList.add("hidden")));

function bootGame(onReady) {
  Game.load({
    canvas: $("canvas"),
    onStatus: t => { $("loading").textContent = t; $("loading").classList.toggle("hidden", !t); },
    onError: t => { $("loading").textContent = t; $("loading").classList.remove("hidden"); },
    onReady,
  });
}

$("startBtn").addEventListener("click", () => {
  $("startSheet").classList.add("hidden");
  enterFullscreen();
  FullscreenKeeper.init();
  WakeLock.init();
  Sound.init().then(() => Sound.setMuted(S.muted));
  if (SOLO) {
    bootGame(startGame);
    return;
  }
  // 방 만들기: 게임 파일을 받는 동안 방을 열고, 친구들이 들어오면 방장이 '게임 시작'
  bootGame(() => {
    $("loading").textContent = "친구들이 다 들어오면 '게임 시작'을 누르세요";
    $("lobbyStart").disabled = false;
    $("lobbyStart").textContent = "모두 들어왔어요 · 게임 시작";
  });
  openRoom();
  updateLobby();
  openSheet("inviteSheet");
});
if (!SOLO) {
  $("lobbyStart").addEventListener("click", () => { if (Game.ready) startGame(); });
  $("inviteBtn").addEventListener("click", () => openSheet("inviteSheet"));
}
$("menuBtn").addEventListener("click", () => openSheet("menuSheet"));
$("fsBtn").addEventListener("click", toggleFullscreen);
$("muteBtn").addEventListener("click", () => {
  S.muted = !S.muted;
  lsSet("hostMuted", S.muted ? "1" : "0");
  Sound.setMuted(S.muted);
  $("muteBtn").textContent = S.muted ? "🔇" : "🔊";
  toast(S.muted ? "이 휴대폰 소리 끔" : "이 휴대폰 소리 켬");
});
Vibe.bind($("vibeRow"), $("vibeChk"));
mountInstall($("menuInst"));
$("leaveBtn").addEventListener("click", () => {
  if (!SOLO && !confirm("방을 닫을까요? 친구들 연결도 끊깁니다.")) return;
  sessionStorage.removeItem(LS + "roomCode");
  if (Game.started) keepBram();
  try { S.peer && S.peer.destroy(); } catch { /* 무시 */ }
  location.href = "index.html";
});
$("muteBtn").textContent = S.muted ? "🔇" : "🔊";
window.addEventListener("pagehide", () => { if (Game.started) keepBram(); });

// 방장 1P 터치 패드(블루투스 게임패드·키보드 포함). 게임은 이 입력을 기록을 거쳐서만 받는다
createPad({ root: $("pad"), keyboard: true, onChange: m => { hostPadMask = m; hostLatch |= m; } });
if (SOLO) {
  document.body.classList.add("solo");
  document.title = "배틀 로드 러너 — 혼자 하기";
} else pushRoster();
if (STATS) $("stats").classList.remove("hidden");

// 방장 화면이 가려지면(다른 앱·화면 꺼짐) 모두의 게임이 멈춘다: 돌아왔을 때 알린다
let hiddenWithGuests = false;
document.addEventListener("visibilitychange", () => {
  if (document.hidden) { hiddenWithGuests = Game.started && allGuests().length > 0; return; }
  if (hiddenWithGuests) toast("방장 화면이 가려지면 모두의 게임이 멈춥니다", 4000);
  hiddenWithGuests = false;
});
$("verText").textContent = APP_VERSION_TEXT;
window.__host = S;
