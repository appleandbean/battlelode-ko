// 휴대폰 터치 패드(슈퍼 마리오 워 모바일 pad.js를 PC엔진 패드에 맞게 고침)
// 8방향 십자키 + Ⅱ·Ⅰ + SELECT·RUN. 여러 손가락, 버튼 사이 미끄러지기, 진동, 블루투스 게임패드, 블루투스/PC 키보드.
// 짧게 톡 친 버튼도 놓치지 않게, 누른 버튼은 최소 0.08초(약 5프레임) 동안 눌린 것으로 유지한다.
"use strict";

// 배치는 실제 PC엔진 패드처럼 왼쪽 Ⅱ, 오른쪽 Ⅰ
const PAD_BUTTONS = [
  { label: "Ⅱ", sub: "왼쪽 파기", bits: [PB.II], pos: [0.27, 0.64], size: 0.44, color: "#e8413c" },
  { label: "Ⅰ", sub: "오른쪽 파기", bits: [PB.I], pos: [0.73, 0.40], size: 0.44, color: "#e8413c" },
];
const MIN_HOLD_MS = 80;

function createPad({ root, keyboard = true, onChange }) {
  root.innerHTML = "";
  root.classList.add("pad");
  const el = (tag, cls) => { const e = document.createElement(tag); if (cls) e.className = cls; return e; };

  const dpad = el("div", "pad-dpad");
  const knob = el("div", "pad-knob");
  const ring = el("div", "pad-ring");
  ["up", "down", "left", "right"].forEach(d => ring.appendChild(el("span", "pad-arrow " + d)));
  dpad.append(ring, knob);

  const right = el("div", "pad-buttons");
  for (const b of PAD_BUTTONS) {
    const btn = el("button", "pad-btn");
    btn.type = "button";
    btn.innerHTML = b.label + (b.sub ? `<small>${b.sub}</small>` : "");
    btn.dataset.bits = b.bits.join(",");
    btn.dataset.group = "main";
    btn.style.setProperty("--s", b.size);
    btn.style.setProperty("--c", b.color);
    btn.style.left = (b.pos[0] * 100) + "%";
    btn.style.top = (b.pos[1] * 100) + "%";
    right.appendChild(btn);
  }
  const sys = el("div", "pad-sys");
  for (const [txt, bit] of [["SELECT", PB.SELECT], ["RUN", PB.RUN]]) {
    const b = el("button", "pad-sysbtn");
    b.type = "button";
    b.textContent = txt;
    b.dataset.bits = String(bit);
    b.dataset.group = "sys";
    sys.appendChild(b);
  }

  const left = el("div", "pad-left");
  const rightWrap = el("div", "pad-right");
  left.appendChild(dpad);
  rightWrap.appendChild(right);
  root.append(left, sys, rightWrap);

  const pointers = new Map();
  let dirMask = 0, keyMask = 0, gpMask = 0, mask = 0, enabled = true;
  const DIR_BITS = (1 << PB.UP) | (1 << PB.RIGHT) | (1 << PB.DOWN) | (1 << PB.LEFT);
  const pressedAt = new Array(8).fill(0);
  let holdTimer = 0;

  const bitsOf = elm => {
    let m = 0;
    if (elm && elm.dataset.bits) for (const s of elm.dataset.bits.split(",")) m |= 1 << Number(s);
    return m;
  };
  function recompute() {
    let raw = dirMask | keyMask | gpMask;
    for (const p of pointers.values()) if (p.kind === "btn" && p.el) raw |= bitsOf(p.el);
    if (!enabled) raw = 0;
    const held = keyMask | gpMask;
    root.querySelectorAll("[data-bits]").forEach(b => {
      const bm = bitsOf(b);
      b.classList.toggle("down", [...pointers.values()].some(p => p.kind === "btn" && p.el === b) || ((held & bm) === bm && bm !== 0));
    });
    // 최소 유지: 막 누른 버튼은 0.08초가 지나기 전에 떼도 그때까지 눌린 것으로
    const now = performance.now();
    let m = raw, wait = 0;
    for (let i = 0; i < 8; i++) {
      const bit = 1 << i;
      if ((raw & bit) && !(mask & bit)) pressedAt[i] = now;
      if (!(raw & bit) && (mask & bit) && enabled) {
        const left = pressedAt[i] + MIN_HOLD_MS - now;
        if (left > 0) { m |= bit; wait = Math.max(wait, left); }
      }
    }
    if (wait) { clearTimeout(holdTimer); holdTimer = setTimeout(recompute, wait + 1); }
    if (m !== mask) {
      const pressedNew = m & ~mask;
      mask = m;
      if (pressedNew) Vibe.buzz(pressedNew & DIR_BITS ? 6 : 10);
      onChange && onChange(mask);
    }
  }

  function updateDpad(x, y) {
    const r = dpad.getBoundingClientRect();
    const dx = x - (r.left + r.width / 2), dy = y - (r.top + r.height / 2);
    const rad = r.width / 2, dist = Math.hypot(dx, dy);
    let m = 0;
    if (dist > rad * 0.16) {
      const ang = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360;
      const sector = Math.round(ang / 45) % 8;
      const dirs = [[PB.RIGHT], [PB.RIGHT, PB.DOWN], [PB.DOWN], [PB.DOWN, PB.LEFT],
        [PB.LEFT], [PB.LEFT, PB.UP], [PB.UP], [PB.UP, PB.RIGHT]][sector];
      for (const d of dirs) m |= 1 << d;
    }
    const k = Math.min(dist, rad * 0.55) / (dist || 1);
    knob.style.transform = `translate(calc(-50% + ${dx * k}px), calc(-50% + ${dy * k}px))`;
    dpad.classList.toggle("active", m !== 0);
    dirMask = m;
  }
  function releaseDpad() {
    dirMask = 0;
    knob.style.transform = "translate(-50%, -50%)";
    dpad.classList.remove("active");
  }
  function buttonAt(x, y, group) {
    const e = document.elementFromPoint(x, y);
    const b = e && e.closest ? e.closest("[data-bits]") : null;
    if (!b || !root.contains(b)) return null;
    if (group && b.dataset.group !== group) return null;
    return b;
  }

  let dpadPointer = null;
  const onDown = e => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.preventDefault();
    try { e.target.setPointerCapture(e.pointerId); } catch { /* 무시 */ }
    if (dpad.contains(e.target) || (left.contains(e.target) && !e.target.closest("[data-bits]"))) {
      if (dpadPointer !== null) return;
      dpadPointer = e.pointerId;
      pointers.set(e.pointerId, { kind: "dpad" });
      updateDpad(e.clientX, e.clientY);
    } else {
      const b = buttonAt(e.clientX, e.clientY);
      pointers.set(e.pointerId, { kind: "btn", el: b, group: b ? b.dataset.group : "main" });
    }
    recompute();
  };
  const onMove = e => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    e.preventDefault();
    if (p.kind === "dpad") updateDpad(e.clientX, e.clientY);
    else if (p.group === "main") p.el = buttonAt(e.clientX, e.clientY, "main");
    recompute();
  };
  const end = e => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    pointers.delete(e.pointerId);
    if (p.kind === "dpad") { dpadPointer = null; releaseDpad(); }
    recompute();
  };
  root.addEventListener("pointerdown", onDown, { passive: false });
  root.addEventListener("pointermove", onMove, { passive: false });
  root.addEventListener("pointerup", end);
  root.addEventListener("pointercancel", end);
  root.addEventListener("lostpointercapture", end);
  root.addEventListener("contextmenu", e => e.preventDefault());

  // 블루투스/PC 키보드: 방향키·WASD 이동, Ⅰ = X·K·L, Ⅱ = Z·J, RUN = Enter·Space, SELECT = Shift·Backspace·Tab
  // (Mednafen·RetroArch 기본 배치처럼 Z=Ⅱ, X=Ⅰ)
  const KEYMAP = { ArrowUp: PB.UP, ArrowDown: PB.DOWN, ArrowLeft: PB.LEFT, ArrowRight: PB.RIGHT,
    KeyW: PB.UP, KeyS: PB.DOWN, KeyA: PB.LEFT, KeyD: PB.RIGHT,
    KeyX: PB.I, KeyK: PB.I, KeyL: PB.I, KeyZ: PB.II, KeyJ: PB.II,
    Enter: PB.RUN, NumpadEnter: PB.RUN, Space: PB.RUN,
    ShiftLeft: PB.SELECT, ShiftRight: PB.SELECT, Backspace: PB.SELECT, Tab: PB.SELECT };
  const keysDown = new Map();   // 같은 버튼에 키가 여러 개라 키마다 따로 센다
  const onKey = down => e => {
    if (down && e.target && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;   // 떼기는 늘 받아 키가 눌린 채 남지 않게
    const bit = KEYMAP[e.code];
    if (bit === undefined) return;
    e.preventDefault();
    if (down) keysDown.set(e.code, bit); else keysDown.delete(e.code);
    keyMask = 0;
    for (const b of keysDown.values()) keyMask |= 1 << b;
    if (down && !e.repeat) usedExternal("kb", "⌨️ 키보드 입력 — 터치 버튼을 접었어요(🎮로 다시 펼치기)");
    recompute();
  };
  if (keyboard) { window.addEventListener("keydown", onKey(true)); window.addEventListener("keyup", onKey(false)); }

  // ───── 블루투스·USB 게임패드 ─────
  // 표준 배치(standard): 1 오른쪽(B/○)·3 위(Y/△)·5 오른쪽 어깨 = Ⅰ, 0 아래(A/×)·2 왼쪽(X/□)·4 왼쪽 어깨 = Ⅱ
  // (RetroArch 기본처럼 오른쪽 버튼 = Ⅰ, 아래 버튼 = Ⅱ), 8 Select = SELECT, 9 Start = RUN, 12~15 십자키, 왼쪽 스틱.
  // 비표준 배치(안드로이드 일부 패드): 버튼 0~11은 같게 보고, 십자키는 축 6·7 또는 '모자 스위치' 축(9)에서 읽는다.
  const GP_MAP = { 0: 1 << PB.II, 1: 1 << PB.I, 2: 1 << PB.II, 3: 1 << PB.I, 4: 1 << PB.II, 5: 1 << PB.I,
    8: 1 << PB.SELECT, 9: 1 << PB.RUN, 12: 1 << PB.UP, 13: 1 << PB.DOWN, 14: 1 << PB.LEFT, 15: 1 << PB.RIGHT };
  const DEAD = 0.5;
  const axisDir = (x, y) => (x < -DEAD ? 1 << PB.LEFT : x > DEAD ? 1 << PB.RIGHT : 0) | (y < -DEAD ? 1 << PB.UP : y > DEAD ? 1 << PB.DOWN : 0);
  function hatDir(v) {   // 모자 스위치: -1(위)부터 시계 방향으로 1/7씩, 쉬면 1보다 큰 값
    if (v === undefined || v < -1.05 || v > 1.05) return 0;
    const i = Math.round((v + 1) * 3.5) % 8;
    return [1 << PB.UP, (1 << PB.UP) | (1 << PB.RIGHT), 1 << PB.RIGHT, (1 << PB.RIGHT) | (1 << PB.DOWN),
      1 << PB.DOWN, (1 << PB.DOWN) | (1 << PB.LEFT), 1 << PB.LEFT, (1 << PB.LEFT) | (1 << PB.UP)][i];
  }
  function readPad(gp) {
    let m = 0;
    const btns = gp.mapping === "standard" ? gp.buttons : gp.buttons.slice(0, 12);
    btns.forEach((b, i) => { if (GP_MAP[i] && b && (b.pressed || b.value > 0.5)) m |= GP_MAP[i]; });
    m |= axisDir(gp.axes[0] || 0, gp.axes[1] || 0);
    if (gp.mapping !== "standard") {
      if (gp.axes.length > 7) m |= axisDir(gp.axes[6] || 0, gp.axes[7] || 0);
      if (gp.axes.length > 9) m |= hatDir(gp.axes[9]);
    }
    return m;
  }
  // 게임패드·키보드를 쓰면 터치 버튼을 접고 화면을 크게(상단 🎮 버튼으로 다시 펼침)
  const gpBtn = document.createElement("button");
  gpBtn.type = "button"; gpBtn.className = "tb-btn hidden"; gpBtn.id = "gpBtn"; gpBtn.textContent = "🎮";
  gpBtn.title = "터치 버튼 보이기/숨기기";
  const tb = document.querySelector(".tb");
  if (tb) tb.insertBefore(gpBtn, document.getElementById("menuBtn"));
  let gpModeAuto = true;
  const setGpMode = on => { document.body.classList.toggle("gp-mode", on); gpBtn.classList.toggle("on", on); };
  gpBtn.addEventListener("click", () => { gpModeAuto = false; setGpMode(!document.body.classList.contains("gp-mode")); });
  const seenExternal = new Set();
  function usedExternal(key, msg) {
    gpBtn.classList.remove("hidden");
    if (seenExternal.has(key)) return;
    seenExternal.add(key);
    toast(msg, 3000);
    if (gpModeAuto) { setGpMode(true); pointers.clear(); dpadPointer = null; releaseDpad(); recompute(); }
  }

  let gpRaf = 0, gpTimer = 0, gpShown = false;
  // 애니메이션 프레임과 타이머가 각자 자기 예약만 지운다(한쪽이 다른 쪽 예약을 지우면 반복이 겹겹이 쌓임)
  const rafTick = () => { gpRaf = 0; pollGamepads(); };
  const timerTick = () => { gpTimer = 0; pollGamepads(); };
  function pollGamepads() {
    let m = 0, any = false;
    for (const gp of (navigator.getGamepads ? navigator.getGamepads() : [])) {
      if (!gp || !gp.connected) continue;
      any = true;
      const pm = readPad(gp);
      if (pm) usedExternal("gp" + gp.index, `🎮 게임패드 연결됨: ${String(gp.id).replace(/\s*\(.*$/, "").slice(0, 40) || "패드"}`);
      m |= pm;
    }
    if (m !== gpMask) { gpMask = m; recompute(); }
    // 패드가 모두 끊기면 터치 패드로 돌아간다(키보드를 쓰던 중이면 그대로)
    if (any !== gpShown) {
      gpShown = any;
      if (any) gpBtn.classList.remove("hidden");
      else if (!seenExternal.has("kb")) { gpBtn.classList.add("hidden"); setGpMode(false); }
    }
    if (any) startPoll();
  }
  // 애니메이션 프레임 + 타이머: 가려진 페이지는 애니메이션 프레임이 드물어도 버튼을 놓치지 않게
  const startPoll = () => {
    if (!gpRaf) gpRaf = requestAnimationFrame(rafTick);
    if (!gpTimer) gpTimer = setTimeout(timerTick, 16);
  };
  window.addEventListener("gamepadconnected", startPoll);
  window.addEventListener("gamepaddisconnected", e => {
    if (e.gamepad) seenExternal.delete("gp" + e.gamepad.index);
    toast("🎮 게임패드 연결이 끊겼어요");
    startPoll();
  });
  startPoll();   // 이미 연결된 패드(브라우저는 버튼을 한 번 눌러야 보여 준다)

  const blur = () => { keyMask = 0; keysDown.clear(); gpMask = 0; pointers.clear(); dpadPointer = null; releaseDpad(); recompute(); };
  window.addEventListener("blur", blur);
  document.addEventListener("visibilitychange", () => { if (document.hidden) blur(); });

  return {
    get mask() { return mask; },
    setEnabled(v) { enabled = !!v; root.classList.toggle("disabled", !enabled); recompute(); },
  };
}
