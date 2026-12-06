// 게임(PC엔진 에뮬레이터 beetle-pce-fast 웹어셈블리) 불러오기·프레임 진행·화면·소리.
// 각자 실행: 모든 휴대폰이 같은 롬·같은 백업 메모리에서 출발해 같은 프레임별 버튼 입력으로 진행한다 → 같은 장면.
// 게임은 페이지가 부를 때만 한 프레임씩 진행한다(스스로 시간을 재지 않음).
"use strict";

const FRAME_MS = 1000 / 59.82;   // PC엔진(NTSC) 프레임 간격
const HASH_EVERY = 30;           // 이 간격(프레임, 약 0.5초)마다 방장이 상태 요약을 함께 보내 어긋남을 확인한다
const CHUNK = 1200;              // 따라잡기용 기록을 나눠 보내는 크기(프레임)
const SNAP_EVERY = 600;          // 방장이 따라잡기용 상태 저장본을 만드는 간격(프레임, 약 10초)

// ───────── 소리 ─────────
const Sound = {
  ctx: null, node: null, muted: false, catchup: false, ok: false,
  async init() {
    if (this.ctx) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      try { this.ctx = new AC({ sampleRate: 44100, latencyHint: "interactive" }); } catch { this.ctx = new AC({ latencyHint: "interactive" }); }
      await this.ctx.audioWorklet.addModule("js/audio-worklet.js?v=" + APP_BUILD);
      this.node = new AudioWorkletNode(this.ctx, "blr-audio", { outputChannelCount: [2] });
      this.node.connect(this.ctx.destination);
      this.ok = true;
    } catch (e) { console.warn("소리를 켜지 못함", e); this.ok = false; }
    // 휴대폰은 사용자가 화면을 만질 때만 소리를 켤 수 있으므로, 만질 때마다 멈춘 소리를 다시 켠다
    const resume = () => { if (this.ctx && this.ctx.state === "suspended") this.ctx.resume().catch(() => {}); };
    ["pointerdown", "touchend", "keydown"].forEach(ev => window.addEventListener(ev, resume, { capture: true, passive: true }));
    resume();
  },
  get playing() { return this.ok && !this.muted && !this.catchup; },
  push(i16, frames) {
    if (!this.playing || !frames) return;
    const f = new Float32Array(frames * 2);
    for (let i = 0; i < f.length; i++) f[i] = i16[i] / 32768;
    this.node.port.postMessage(f, [f.buffer]);
  },
  setMuted(m) { this.muted = !!m; if (this.muted && this.node) this.node.port.postMessage("clear"); },
  setCatchup(c) { if (this.catchup !== !!c) { this.catchup = !!c; if (this.node) this.node.port.postMessage("clear"); } },
};

// ───────── 롬 ─────────
// 기본은 사이트의 game/blr.pce. 없으면(롬을 빼고 게시한 경우) 휴대폰의 롬 파일을 골라 이 휴대폰에 기억한다.
async function loadRom(onStatus) {
  try {
    const r = await fetch("game/blr.pce?v=" + GAME_BUILD);
    if (r.ok) { const u8 = new Uint8Array(await r.arrayBuffer()); if (u8.length >= 0x8000) return u8; }
  } catch { /* 아래로 */ }
  const saved = lsGet("rom");
  if (saved) { try { return unb64(saved); } catch { /* 아래로 */ } }
  onStatus && onStatus("");
  return await new Promise(resolve => {
    const box = document.createElement("div");
    box.className = "sheet";
    box.innerHTML = `<div class="sheet-card center"><h2>롬 파일 고르기</h2>
      <p class="hint">이 사이트에는 게임 롬이 들어 있지 않아요. 한글판 롬 <b>배틀 로드 러너 (한글).pce</b>를 골라 주세요(이 휴대폰에 기억합니다).</p>
      <input type="file" accept=".pce,application/octet-stream"></div>`;
    document.body.appendChild(box);
    box.querySelector("input").addEventListener("change", async e => {
      const f = e.target.files[0];
      if (!f) return;
      let u8 = new Uint8Array(await f.arrayBuffer());
      if ((u8.length & 0x1fff) === 512) u8 = u8.subarray(512);   // 복사기 머리말 제거
      if (crc32(u8) !== ROM_CRC && !confirm("한글판 롬과 다른 파일이에요(친구와 같이 하려면 모두 같은 롬이어야 해요). 그래도 쓸까요?")) return;
      lsSet("rom", b64(u8));
      box.remove();
      resolve(u8);
    });
  });
}

// ───────── 게임 ─────────
const Game = {
  M: null,
  ready: false,    // 롬을 넣고 전원을 켤 준비가 됨(frame 0 앞)
  started: false,  // 진행 시작
  frame: 0,        // 지금까지 진행한 프레임 수(다음에 진행할 프레임 번호)
  romCrc: 0,
  canvas: null, ctx2d: null, img: null, w: 0, h: 0,

  async load({ canvas, onStatus, onReady, onError }) {
    if (this.M) return;
    this.canvas = canvas;
    this.ctx2d = canvas.getContext("2d", { alpha: false });
    canvas.addEventListener("contextmenu", e => e.preventDefault());
    try {
      onStatus && onStatus("게임 파일 받는 중…");
      await new Promise((res, rej) => {
        const sc = document.createElement("script");
        sc.src = "game/blr.js?v=" + GAME_BUILD;
        sc.onload = res;
        sc.onerror = () => rej(new Error("게임 파일을 찾지 못했어요(game/blr.js)."));
        document.body.appendChild(sc);
      });
      const [M, rom] = await Promise.all([
        createBLR({ locateFile: f => "game/" + f + "?v=" + GAME_BUILD, print: t => console.log(t), printErr: t => console.warn(t) }),
        loadRom(onStatus),
      ]);
      this.M = M;
      this.romCrc = crc32(rom);
      M.FS.writeFile("/game.pce", rom);
      if (!M._blr_init()) throw new Error("롬을 켜지 못했어요.");
      this.ready = true;
      onReady && onReady();
    } catch (e) {
      console.error(e);
      onError && onError("게임을 켜지 못했어요: " + (e.message || e));
    }
  },

  bram() { const p = this.M._blr_bram_ptr(), n = this.M._blr_bram_size(); return this.M.HEAPU8.slice(p, p + n); },
  setBram(u8) { if (!u8) return; const p = this.M._blr_bram_ptr(), n = this.M._blr_bram_size(); this.M.HEAPU8.set(u8.subarray(0, n), p); },

  // frame 0에서 출발(백업 메모리를 정해진 내용으로 맞춘 뒤)
  start(bram) {
    if (!this.ready || this.started) return false;
    if (bram) this.setBram(bram);
    this.started = true;
    this.frame = 0;
    return true;
  },
  // 상태 저장본에서 출발(늦게 들어온 참가자)
  startFromState(u8, frame) {
    if (!this.ready || !u8.length || u8.length > this.M._blr_state_max()) return false;
    this.M.HEAPU8.set(u8, this.M._blr_state_ptr());
    if (!this.M._blr_load_state(u8.length)) return false;
    this.started = true;
    this.frame = frame;
    return true;
  },
  saveState() { const n = this.M._blr_save_state(); const p = this.M._blr_state_ptr(); return this.M.HEAPU8.slice(p, p + n); },

  // 한 프레임: a = 5바이트 입력(1P~5P), present = 화면에 그림
  step(a, off, present) {
    const M = this.M;
    M._blr_frame(a[off], a[off + 1], a[off + 2], a[off + 3], a[off + 4]);
    this.frame++;
    // 소리·그리기에서 예외가 나도 프레임 수와 입력 위치는 어긋나지 않게(결정론과 무관한 부분)
    try {
      if (Sound.playing) Sound.push(M.HEAP16.subarray(M._blr_audio_ptr() >> 1, (M._blr_audio_ptr() >> 1) + M._blr_audio_frames() * 2), M._blr_audio_frames());
      if (present) this.present();
    } catch (e) { console.warn("소리·그리기 실패", e); }
  },
  present() {
    const M = this.M, ptr = M._blr_present(), w = M._blr_video_w(), h = M._blr_video_h();
    if (w !== this.w || h !== this.h || !this.img) {
      this.w = w; this.h = h;
      this.canvas.width = w; this.canvas.height = h;
      this.img = new ImageData(new Uint8ClampedArray(M.HEAPU8.buffer, ptr, w * h * 4), w, h);
      // PC엔진 화소 비율: 256폭 8:7, 336~352폭 6:7, 512폭 4:7
      const par = w <= 300 ? 8 / 7 : w <= 400 ? 6 / 7 : 4 / 7;
      document.documentElement.style.setProperty("--ar", (w * par / h).toFixed(4));
    }
    this.ctx2d.putImageData(this.img, 0, 0);
  },
  hash() { return this.M._blr_hash() >>> 0; },
};

// 프레임별 입력 기록(5바이트 × 프레임). 늘어나는 Uint8Array
class InputLog {
  constructor() { this.a = new Uint8Array(5 * 4096); this.n = 0; }
  push5(p) { this.ensure(this.n + 1); this.a.set(p, this.n * 5); this.n++; }
  pushBytes(u8) { const k = u8.length / 5 | 0; this.ensure(this.n + k); this.a.set(u8.subarray(0, k * 5), this.n * 5); this.n += k; }
  ensure(f) { if (f * 5 > this.a.length) { const b = new Uint8Array(Math.max(f * 5, this.a.length * 2)); b.set(this.a.subarray(0, this.n * 5)); this.a = b; } }
  slice(f0, f1) { return this.a.slice(f0 * 5, f1 * 5); }
  get length() { return this.n; }
}

// 시험·측정용(헤드리스 브라우저 시험이 읽는다)
window.__blr = { Game, Sound };
