// "📲 앱으로 설치" 단추(스파이×4 install.ts를 그대로 옮김): 크롬(안드로이드·PC)·삼성 인터넷은 설치 창,
// 아이폰 사파리처럼 설치 창이 없는 브라우저는 그 브라우저의 메뉴 순서를 보여 준다.
// 페이지 <head>에서 beforeinstallprompt를 미리 받아 window.__installEvent에 둔다(이 파일보다 먼저 올 수 있음).
"use strict";

// 이미 설치한 앱(홈 화면 아이콘)으로 열린 페이지인가
function runningAsApp() {
  const mm = q => { try { return matchMedia(q).matches; } catch { return false; } };
  return mm("(display-mode: standalone)") || mm("(display-mode: minimal-ui)") ||
    (mm("(display-mode: fullscreen)") && !document.fullscreenElement) ||   // 탭의 전체 화면도 fullscreen으로 잡히므로 뺀다
    navigator.standalone === true || document.referrer.startsWith("android-app://");
}

function browserKind() {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "ios";
  if (/SamsungBrowser/.test(ua)) return "samsung";
  return "other";
}

const INSTALL_HINTS = {
  ios: "아이폰·아이패드: 사파리 아래(또는 위)의 <b>공유 버튼(네모에 위 화살표)</b> → <b>홈 화면에 추가</b>를 누르세요. 사파리에서만 됩니다.",
  samsung: "삼성 인터넷: 주소창의 <b>설치 아이콘</b>을 누르거나, 아래 <b>메뉴(≡) → 현재 페이지 추가 → 홈 화면</b>을 누르세요.",
  other: "크롬: 오른쪽 위 <b>⋮ 메뉴 → 앱 설치</b>(또는 <b>홈 화면에 추가 → 설치</b>)를 누르세요. 이미 설치했다면 홈 화면·앱 목록의 아이콘으로 여세요.",
};

// 설치 단추를 parent 끝에 붙인다. 앱으로 열렸으면 붙이지 않는다.
function mountInstall(parent, appName) {
  if (!parent || runningAsApp()) return;
  appName = appName || (document.querySelector('meta[name="apple-mobile-web-app-title"]') || {}).content || document.title;
  const box = document.createElement("div");
  box.className = "inst";
  box.innerHTML = '<button type="button" class="instBtn">📲 앱으로 설치 (홈 화면 아이콘)</button><div class="instHint hidden"></div>';
  parent.appendChild(box);
  const btn = box.querySelector("button"), hint = box.querySelector(".instHint");
  const say = html => { hint.innerHTML = html; hint.classList.remove("hidden"); };
  const ready = () => window.__installEvent;
  const label = () => { btn.textContent = ready() ? "📲 앱으로 설치 (홈 화면 아이콘)" : "📲 앱으로 설치하는 법"; };
  label();
  window.addEventListener("installready", label);
  btn.addEventListener("click", async () => {
    const ev = ready();
    if (!ev) { say(INSTALL_HINTS[browserKind()]); return; }
    window.__installEvent = undefined;   // 설치 창은 이벤트 하나에 한 번만 띄울 수 있다
    try {
      await ev.prompt();
      const { outcome } = await ev.userChoice;
      if (outcome === "accepted") {
        btn.classList.add("hidden");
        say(`설치하고 있어요. 다음부터는 홈 화면(앱 목록)의 <b>${appName}</b> 아이콘으로 여세요. 주소창 없이 전체 화면으로 열려요.`);
      } else {
        label();
        say("설치를 취소했어요. 나중에 이 단추나 브라우저 메뉴에서 다시 설치할 수 있어요.");
      }
    } catch { say(INSTALL_HINTS[browserKind()]); }
  });
  window.addEventListener("appinstalled", () => {
    btn.classList.add("hidden");
    say(`설치됐어요! 홈 화면(앱 목록)의 <b>${appName}</b> 아이콘으로 여세요.`);
  });
}
