/*
 * Course-advisor chat widget, embeddable on any website:
 *
 *   <script src="https://chat.example.com/widget.js" defer
 *           data-position="right"></script>
 *
 * The launcher is an animated orb robot (inline SVG): it floats, its glow ring
 * shimmers, it blinks and follows the pointer with its eyes; tapping it opens the chat.
 * Talks to /api/chat, /api/lead and /api/feedback on the origin the script was
 * loaded from. Every brand string, colour, contact and course comes from the brand
 * config the server bakes into this file (config/brand.json). Renders inside a shadow
 * root so the host site's CSS can't touch it. Animations use transform/opacity only.
 */
(function () {
  if (window.__courseChatWidget) return;
  window.__courseChatWidget = true;
  // Brand config, substituted by the server (see src/http/routes/site.js).
  var BRAND = /*__BRAND_CONFIG__*/null;
  if (!BRAND) return;
  var W = BRAND.widget, C = BRAND.colors;
  // A random id for this browser, sent with leads and site events so visits can be linked to a lead.
  function dtVid() {
    try {
      var v = localStorage.getItem(W.storageKey + "-vid");
      if (!v) { v = "v" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10); localStorage.setItem(W.storageKey + "-vid", v); }
      return v;
    } catch (e) { return ""; }
  }

  var script = document.currentScript;
  var BASE = new URL(".", script ? script.src : location.href).href;
  var API = function (p) { return new URL("api/" + p, BASE).href; };
  var POSITION = (script && script.getAttribute("data-position")) === "left" ? "left" : "right";
  var KEY = W.storageKey;
  var TTL_MS = 7 * 24 * 60 * 60 * 1000;
  var BOT_NAME = BRAND.botName;
  var CONTACT = {
    wa: BRAND.contact.whatsapp,
    inTel: BRAND.contact.primaryTel,
    inLabel: BRAND.contact.primaryLabel,
    inRegion: BRAND.contact.primaryRegion,
    usTel: BRAND.contact.secondaryTel,
    usLabel: BRAND.contact.secondaryLabel,
    usRegion: BRAND.contact.secondaryRegion,
    email: BRAND.contact.email,
  };
  var GREETING = W.greeting;
  var CHIPS = W.chips;
  var COURSE_PAGE = new RegExp(W.coursePagePattern);
  // On a course page, greet with that course's name and course-specific quick replies
  // (as Simplilearn's "Welcome to the … Program!"), instead of the generic welcome.
  function courseName() {
    if (!COURSE_PAGE.test(location.pathname)) return "";
    var og = document.querySelector('meta[property="og:title"]');
    var t = ((og && og.content) || document.title || "").split("|")[0].split(":")[0].split(" – ")[0].trim();
    t = t.replace(/\s+in India$/i, "");
    if (t.length > 60) t = t.replace(/\s*\([^)]*\)\s*$/, "");
    return t.length >= 4 && t.length <= 60 ? t : "";
  }
  var COURSE = courseName();
  if (COURSE) {
    GREETING = "Hi 👋 Welcome to the **" + COURSE + "** page.\n\n" +
      "Ask me anything about it: fees and EMI, the syllabus, the next batch, or whether it fits your background.";
    CHIPS = [
      ["Fees & EMI 💰", "What is the fee for this course, and can I pay in EMI?"],
      ["Syllabus 📘", "What does this course cover? List the modules."],
      ["Next batch 📅", "When does the next batch of this course start?"],
      ["Is it right for me? 🤔", "Is this course right for my background?"],
      ["Talk to an advisor", "__contact__"],
    ];
  }

  // ---------- state ----------
  function storageGet(store, k) {
    try { return JSON.parse(store.getItem(k)); } catch (e) { return null; }
  }
  function storageSet(store, k, v) {
    try { store.setItem(k, JSON.stringify(v)); } catch (e) {}
  }
  var saved = storageGet(localStorage, KEY);
  var state = saved && Date.now() - (saved.at || 0) < TTL_MS ? saved : { open: false, messages: [] };
  // Name + WhatsApp number: compulsory after the first answer, asked once and kept
  // across visits. The session id groups one conversation on the server.
  var contact = storageGet(localStorage, KEY + "-contact");
  function newSession() { return "s" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  if (!state.session) state.session = newSession();
  var flags = storageGet(sessionStorage, KEY + "-flags") || {};
  var busy = false;
  function save() {
    state.at = Date.now();
    storageSet(localStorage, KEY, state);
  }
  function setFlag(k) {
    flags[k] = true;
    storageSet(sessionStorage, KEY + "-flags", flags);
  }

  // ---------- robot mascot (inline SVG) ----------
  // A glossy orb head with a dark visor, white eyes and an iridescent glow ring.
  // Each copy needs its own gradient ids, since they share one shadow root.
  var svgCount = 0;
  function robotSVG(withShadow) {
    var p = "rb" + svgCount++;
    var defs =
      "<defs>" +
      '<radialGradient id="' + p + 's" cx="36%" cy="28%" r="78%"><stop offset="0" stop-color="#ffffff"/>' +
      '<stop offset=".55" stop-color="#eef2f8"/><stop offset="1" stop-color="#c5cfe0"/></radialGradient>' +
      '<linearGradient id="' + p + 'r" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="' + C.ring[0] + '"/>' +
      '<stop offset=".35" stop-color="' + C.ring[1] + '"/><stop offset=".7" stop-color="' + C.ring[2] + '"/><stop offset="1" stop-color="' + C.ring[3] + '"/></linearGradient>' +
      '<linearGradient id="' + p + 'v" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#232838"/>' +
      '<stop offset="1" stop-color="#05060b"/></linearGradient>' +
      '<radialGradient id="' + p + 'e" cx="50%" cy="35%" r="65%"><stop offset="0" stop-color="#ffffff"/>' +
      '<stop offset="1" stop-color="#dfe8ff"/></radialGradient>' +
      '<filter id="' + p + 'b" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="3.2"/></filter>' +
      '<filter id="' + p + 'g" x="-20%" y="-40%" width="140%" height="180%"><feGaussianBlur stdDeviation="1.6"/></filter>' +
      "</defs>";
    var R = "url(#" + p + "r)";
    return (
      '<svg viewBox="' + (withShadow ? "0 0 120 124" : "8 6 104 104") + '" aria-hidden="true">' + defs +
      (withShadow ? '<ellipse class="shadow" cx="60" cy="117" rx="26" ry="4" fill="' + C.ink + '" opacity=".16"/>' : "") +
      '<g class="float">' +
      '<g class="ringg"><circle cx="60" cy="58" r="47" fill="none" stroke="' + R + '" stroke-width="6" opacity=".55" filter="url(#' + p + 'b)"/></g>' +
      '<circle cx="60" cy="58" r="44" fill="url(#' + p + 's)"/>' +
      '<ellipse cx="45" cy="30" rx="17" ry="8" fill="#fff" opacity=".9"/>' +
      '<rect x="25" y="39" width="70" height="40" rx="20" fill="url(#' + p + 'v)"/>' +
      '<rect class="rim" x="25" y="39" width="70" height="40" rx="20" fill="none" stroke="' + R + '" stroke-width="3" filter="url(#' + p + 'g)"/>' +
      '<rect x="25" y="39" width="70" height="40" rx="20" fill="none" stroke="' + R + '" stroke-width="1.2" opacity=".9"/>' +
      '<g class="eyes"><ellipse class="eye" cx="48" cy="59" rx="6.2" ry="8.2" fill="url(#' + p + 'e)"/>' +
      '<ellipse class="eye" cx="72" cy="59" rx="6.2" ry="8.2" fill="url(#' + p + 'e)"/></g>' +
      "</g></svg>"
    );
  }

  // ---------- DOM ----------
  // A custom element, not a div: some themes hide div:empty, and a shadow
  // host has no light-DOM children, so a div host would be hidden.
  var host = document.createElement("course-chat");
  host.id = "course-chat";
  host.style.cssText = "display:block;position:fixed;z-index:2147483000;bottom:0;" + POSITION + ":0;width:0;height:0;";
  document.body.appendChild(host);
  var root = host.attachShadow({ mode: "open" });
  var side = POSITION;
  var other = side === "right" ? "left" : "right";

  // Palette: navy ink, indigo accents, iridescent glow, airy blue-grey background.
  var NAVY = C.ink, ACCENT = C.accent, FOCUS = C.focus, INK_TEXT = C.text, MUTED = C.muted;
  var FONT = BRAND.font.family;
  var css =
    "@import url('" + new URL(BRAND.font.cssUrl, BASE).href + "');" +
    ":host{all:initial}*{box-sizing:border-box;font-family:'" + FONT + "',system-ui,-apple-system,'Segoe UI',sans-serif}" +
    "button{font:inherit}" +

    // robot launcher
    ".robot{position:fixed;bottom:12px;" + side + ":14px;width:84px;height:88px;padding:0;border:0;background:transparent;" +
    "cursor:pointer;filter:drop-shadow(0 10px 16px rgba(28,36,104,.22));transition:transform .25s ease,opacity .25s ease;" +
    "-webkit-tap-highlight-color:transparent}" +
    ".robot:hover{transform:translateY(-3px) scale(1.06)}" +
    ".robot:focus-visible{outline:3px solid " + FOCUS + ";outline-offset:2px;border-radius:50%}" +
    ".robot.hide{opacity:0;transform:scale(.4) translateY(30px);pointer-events:none}" +
    "svg{overflow:visible;display:block}.robot svg{width:100%;height:100%}" +
    ".shadow,.eye,.ringg,.rim{transform-box:fill-box;transform-origin:center}" +
    ".robot .float,.hero .float{animation:float 3.4s ease-in-out infinite}" +
    "@keyframes float{0%,100%{transform:translateY(0)}50%{transform:translateY(-6px)}}" +
    ".robot.jump .float{animation:jump .3s ease-out}" +
    "@keyframes jump{0%{transform:translateY(0)}45%{transform:translateY(-18px) scale(1.08)}100%{transform:translateY(-3px)}}" +
    ".shadow{animation:shadow 3.4s ease-in-out infinite}" +
    "@keyframes shadow{0%,100%{transform:scale(1);opacity:.16}50%{transform:scale(.8);opacity:.08}}" +
    ".ringg{animation:spin 7s linear infinite}" +
    "@keyframes spin{to{transform:rotate(360deg)}}" +
    ".rim{animation:rim 2.8s ease-in-out infinite}" +
    "@keyframes rim{0%,100%{opacity:1}50%{opacity:.45}}" +
    ".eye{animation:blink 4.8s infinite}" +
    "@keyframes blink{0%,44%,50%,100%{transform:scaleY(1)}47%{transform:scaleY(.12)}}" +
    ".eyes{transition:transform .18s ease-out}" +
    ".tip{position:absolute;top:26px;" + other + ":88px;white-space:nowrap;background:" + NAVY + ";color:#fff;font-size:12.5px;font-weight:600;" +
    "padding:7px 13px;border-radius:999px;opacity:0;transform:translateX(" + (side === "right" ? "8px" : "-8px") + ");" +
    "transition:opacity .2s,transform .2s;pointer-events:none;box-shadow:0 6px 16px rgba(28,36,104,.25)}" +
    ".robot:hover .tip{opacity:1;transform:none}" +
    ".badge{position:absolute;top:4px;" + side + ":6px;min-width:20px;height:20px;padding:0 5px;border-radius:10px;" +
    "background:#ef4444;color:#fff;font-size:11px;font-weight:700;display:flex;align-items:center;justify-content:center;" +
    "box-shadow:0 0 0 2px #fff;opacity:0;transform:scale(.4);transition:opacity .2s,transform .2s}" +
    ".badge.on{opacity:1;transform:none}" +

    // close button shown while the window is open
    ".fab{position:fixed;bottom:20px;" + side + ":24px;width:56px;height:56px;border-radius:50%;border:0;cursor:pointer;" +
    "background:" + NAVY + ";color:#fff;display:flex;align-items:center;justify-content:center;" +
    "box-shadow:0 10px 24px rgba(28,36,104,.35);opacity:0;transform:scale(.5) rotate(-90deg);pointer-events:none;" +
    "transition:opacity .25s,transform .25s}" +
    ".fab.on{opacity:1;transform:none;pointer-events:auto}.fab svg{width:22px;height:22px}" +

    // proactive message (teaser) card
    ".teaser{position:fixed;bottom:110px;" + side + ":22px;width:300px;background:#fff;border-radius:20px;padding:14px 14px 12px;" +
    "box-shadow:0 18px 44px rgba(28,36,104,.16);opacity:0;transform:translateY(12px) scale(.96);transform-origin:bottom " + side + ";" +
    "pointer-events:none;transition:opacity .28s,transform .28s}" +
    ".teaser.on{opacity:1;transform:none;pointer-events:auto}" +
    ".teaser .who{display:flex;align-items:center;gap:8px;font-size:12.5px;font-weight:700;color:" + NAVY + ";margin-bottom:8px}" +
    ".teaser .who .av{width:28px;height:28px;margin:0}" +
    ".teaser p{margin:0 0 10px;font-size:14px;line-height:1.5;color:" + INK_TEXT + "}" +
    ".teaser .x{position:absolute;top:8px;right:8px;width:26px;height:26px;border-radius:50%;border:0;background:#eef1f8;" +
    "color:" + MUTED + ";cursor:pointer;font-size:12px}" +
    ".teaser .chips{justify-content:flex-start}" +

    // chat window
    ".panel{position:fixed;bottom:92px;" + side + ":24px;width:376px;height:min(640px,calc(100vh - 120px));display:flex;flex-direction:column;" +
    "background:linear-gradient(180deg," + C.panelTop + " 0%," + C.panelMid + " 38%," + C.panelBottom + " 100%);border-radius:28px;overflow:hidden;" +
    "box-shadow:0 24px 64px rgba(28,36,104,.22),0 0 0 1px rgba(28,36,104,.05);" +
    "opacity:0;transform:translateY(16px) scale(.92);transform-origin:bottom " + side + ";pointer-events:none;" +
    "transition:opacity .26s ease,transform .26s cubic-bezier(.2,.9,.3,1.2)}" +
    ".panel.open{opacity:1;transform:none;pointer-events:auto}" +
    ".head{display:flex;align-items:center;gap:10px;padding:14px 14px 10px 16px}" +
    ".hav{width:38px;height:38px;flex:none}" +
    ".htxt{flex:1;min-width:0}.htxt b{display:block;font-size:15px;font-weight:700;color:" + NAVY + "}" +
    ".htxt small{display:flex;align-items:center;gap:6px;font-size:12px;color:" + MUTED + "}" +
    ".dot{width:7px;height:7px;border-radius:50%;background:#22c55e;box-shadow:0 0 0 3px rgba(34,197,94,.18);display:inline-block}" +
    ".icon{border:0;background:rgba(255,255,255,.75);color:#4b5275;cursor:pointer;width:32px;height:32px;border-radius:50%;" +
    "display:flex;align-items:center;justify-content:center;box-shadow:0 2px 6px rgba(28,36,104,.08)}" +
    ".icon:hover{background:#fff;color:" + NAVY + "}.icon svg{width:16px;height:16px}" +
    ".hero{display:none;flex-direction:column;align-items:center;text-align:center;padding:10px 24px 8px}" +
    ".panel.fresh .hero{display:flex}.panel.fresh .head .hav{visibility:hidden}" +
    ".hero .orb{width:92px;height:92px;filter:drop-shadow(0 12px 20px rgba(28,36,104,.18))}.hero .orb svg{width:100%;height:100%}" +
    ".hero h2{margin:6px 0 2px;font-size:21px;font-weight:700;color:" + NAVY + "}" +
    ".hero p{margin:0;font-size:13.5px;line-height:1.5;color:" + MUTED + "}" +

    // conversation
    ".log{flex:1;overflow-y:auto;padding:8px 16px 10px;display:flex;flex-direction:column;gap:10px}" +
    ".log>*{flex-shrink:0}" +
    ".grp{display:flex;flex-direction:column;align-items:flex-start;gap:6px;max-width:100%}" +
    ".av{width:30px;height:30px;flex:none;margin:2px 0 0 2px}" +
    ".stack{display:flex;flex-direction:column;gap:6px;align-items:flex-start;max-width:86%;min-width:0}" +
    ".b{background:#fff;color:" + INK_TEXT + ";border-radius:20px;padding:10px 16px;font-size:14.5px;line-height:1.5;" +
    "white-space:pre-wrap;overflow-wrap:anywhere;box-shadow:0 2px 10px rgba(28,36,104,.06);animation:pop .22s ease-out}" +
    "@keyframes pop{from{opacity:0;transform:translateY(6px) scale(.98)}to{opacity:1;transform:none}}" +
    ".b a{color:" + ACCENT + ";font-weight:600;text-decoration:underline;word-break:break-all}" +
    ".b b{color:" + NAVY + "}.b ul{margin:2px 0;padding-left:18px;white-space:normal}.b li{margin:3px 0}" +
    ".me{align-self:flex-end;max-width:80%;background:" + NAVY + ";color:#fff;border-radius:20px;padding:10px 16px;font-size:14.5px;" +
    "line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere;box-shadow:0 4px 12px rgba(28,36,104,.22);animation:pop .2s ease-out}" +
    ".me a{color:#fff}" +
    ".err{align-self:center;font-size:12px;color:#b42318;background:#fff1f0;padding:6px 12px;border-radius:999px}" +
    ".rate{display:flex;gap:2px;margin:-4px 0 0 4px}" +
    ".rate button{border:0;background:transparent;cursor:pointer;font-size:13px;opacity:.4;padding:2px 5px;border-radius:6px}" +
    ".rate button:hover,.rate button.on{opacity:1;background:rgba(255,255,255,.8)}" +
    ".chips{display:flex;flex-wrap:wrap;gap:7px;justify-content:flex-end}" +
    ".panel.fresh .log>.chips{justify-content:center}" +
    ".chip{border:1.5px solid #c8cdea;background:rgba(255,255,255,.75);color:" + ACCENT + ";border-radius:999px;padding:8px 15px;font-size:13.5px;" +
    "cursor:pointer;font-weight:600;transition:background .15s,color .15s,border-color .15s,transform .15s}" +
    ".chip:hover{background:" + NAVY + ";border-color:" + NAVY + ";color:#fff;transform:translateY(-1px)}" +
    ".typing{display:inline-flex;gap:4px;padding:3px 2px}" +
    ".typing i{width:7px;height:7px;border-radius:50%;background:#8a90b8;opacity:.35;animation:tb 1s infinite}" +
    ".typing i:nth-child(2){animation-delay:.15s}.typing i:nth-child(3){animation-delay:.3s}" +
    "@keyframes tb{0%,100%{opacity:.3;transform:translateY(0)}50%{opacity:1;transform:translateY(-3px)}}" +

    // product cards, enrolment and contact boxes
    ".cards{display:flex;gap:10px;overflow-x:auto;padding:2px 2px 8px;scroll-snap-type:x mandatory}" +
    ".card{flex:0 0 228px;scroll-snap-align:start;background:#fff;border-radius:18px;overflow:hidden;" +
    "display:flex;flex-direction:column;box-shadow:0 4px 16px rgba(28,36,104,.08)}" +
    ".card .img{height:112px;background:#e3eaf5 center/cover no-repeat}" +
    ".card .body{padding:10px 12px;display:flex;flex-direction:column;gap:6px;flex:1}" +
    ".card .k{font-size:11px;font-weight:700;color:" + MUTED + ";text-transform:uppercase;letter-spacing:.05em}" +
    ".card .t{font-size:13px;font-weight:600;color:" + INK_TEXT + ";line-height:1.35}" +
    ".card .p{font-size:15px;font-weight:700;color:" + NAVY + "}.card .p s{font-size:12px;color:#8a90b8;font-weight:400;margin-left:6px}" +
    ".row{display:flex;gap:6px;margin-top:auto}" +
    ".btn{flex:1;display:inline-flex;align-items:center;justify-content:center;gap:4px;padding:9px 10px;border-radius:999px;font-size:13px;font-weight:600;" +
    "cursor:pointer;text-decoration:none;border:1.5px solid #c8cdea;background:#fff;color:" + ACCENT + "}" +
    ".btn:hover{border-color:" + NAVY + ";color:" + NAVY + "}" +
    ".btn.primary{background:" + NAVY + ";border-color:" + NAVY + ";color:#fff}.btn:disabled{opacity:.6;cursor:default}" +
    ".box{background:#fff;border-radius:18px;padding:12px 14px;display:flex;flex-direction:column;" +
    "gap:8px;font-size:13px;color:" + INK_TEXT + ";box-shadow:0 4px 16px rgba(28,36,104,.08)}" +
    ".box .box{box-shadow:none;padding:0}" +
    ".box b{font-size:14px;color:" + NAVY + "}.box .ok{color:#15803d;font-weight:700}" +
    ".grid{display:grid;grid-template-columns:1fr 1fr;gap:6px}" +
    ".box input,.box select{width:100%;padding:10px 14px;border:1.5px solid #dfe3f1;border-radius:999px;font-size:13px;color:" + INK_TEXT + ";background:#f8f9fc;outline:none}" +
    ".gate form{display:flex;flex-direction:column;gap:8px}.ph{display:flex;gap:6px}.ph select{flex:0 0 118px;width:118px;padding:10px 8px}" +
    ".gate .msgline{color:#b42318;font-size:12px}.gate .fine{font-size:11px;color:#8a90b8;line-height:1.4}" +
    "textarea:disabled{cursor:not-allowed}" +
    ".box input:focus,.box select:focus{border-color:" + FOCUS + ";background:#fff}" +

    // composer
    "form.send{display:flex;align-items:flex-end;gap:8px;margin:6px 14px 6px;padding:5px 5px 5px 16px;background:#fff;border-radius:26px;" +
    "box-shadow:0 4px 14px rgba(28,36,104,.08)}" +
    "textarea{flex:1;resize:none;border:0;padding:9px 0;font-size:14.5px;max-height:110px;outline:none;color:" + INK_TEXT + ";background:transparent;line-height:1.4}" +
    "textarea::placeholder{color:#a3a8c3}" +
    ".go{border:0;border-radius:50%;width:38px;height:38px;flex:none;cursor:pointer;display:flex;align-items:center;justify-content:center;" +
    "background:" + NAVY + ";color:#fff;transition:transform .15s,background .15s,color .15s}" +
    ".go:hover{transform:scale(1.06)}.go:disabled{background:#e6e9f3;color:#a3a8c3;cursor:default;transform:none}.go svg{width:17px;height:17px}" +
    ".foot{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:2px 20px 12px;font-size:11px;color:#8a90b8}" +
    ".foot button{border:0;background:transparent;color:" + ACCENT + ";font-weight:700;cursor:pointer;font-size:12px;white-space:nowrap;padding:0}" +

    "@media (max-width:480px){" +
    ".panel{" + side + ":0!important;bottom:0!important;width:100vw;height:100dvh!important;border-radius:0}" +
    ".fab{display:none}.robot{width:74px;height:78px;" + side + ":8px}" +
    ".teaser{" + side + ":12px;width:calc(100vw - 24px);bottom:96px}.tip{display:none}}" +
    "@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}";

  var ICON_SEND = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>';
  var ICON_X = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>';
  var ICON_DOWN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>';
  var ICON_RESET = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/></svg>';

  root.innerHTML =
    "<style>" + css + "</style>" +
    '<div class="teaser" role="status"><button class="x" aria-label="Dismiss">✕</button>' +
    '<div class="who"><span class="av">' + robotSVG(false) + "</span>" + esc(BOT_NAME) + "</div><p></p><div class=\"chips\"></div></div>" +
    '<button class="robot" aria-label="Chat with the ' + esc(BRAND.shortName) + ' AI assistant">' + robotSVG(true) +
    '<span class="tip">' + esc(W.launcherTip) + '</span><span class="badge">1</span></button>' +
    '<button class="fab" aria-label="Close chat">' + ICON_X + "</button>" +
    '<section class="panel" role="dialog" aria-label="' + esc(BRAND.shortName) + ' AI assistant chat">' +
    '<div class="head"><span class="hav">' + robotSVG(false) + "</span>" +
    '<div class="htxt"><b>' + esc(BOT_NAME) + '</b><small><span class="dot"></span>Online · replies instantly</small></div>' +
    '<button class="icon reset" title="Start over" aria-label="Start a new chat">' + ICON_RESET + "</button>" +
    '<button class="icon close" title="Minimise" aria-label="Minimise chat">' + ICON_DOWN + "</button></div>" +
    '<div class="hero"><span class="orb">' + robotSVG(false) + "</span><h2>" + esc(W.heroTitle) + "</h2>" +
    "<p>" + esc(W.heroText) + "</p></div>" +
    '<div class="log" aria-live="polite"></div>' +
    '<form class="send"><textarea rows="1" maxlength="1500" placeholder="Type your message…" aria-label="Your message"></textarea>' +
    '<button class="go" type="submit" aria-label="Send" disabled>' + ICON_SEND + "</button></form>" +
    '<div class="foot"><span>AI assistant · can make mistakes</span><button type="button" class="human">Talk to a human →</button></div>' +
    "</section>";

  var $ = function (sel) { return root.querySelector(sel); };
  var robot = $(".robot"), badge = $(".badge"), fab = $(".fab"), panel = $(".panel"), log = $(".log");
  var form = $("form.send"), input = $("textarea"), goBtn = $(".go"), teaser = $(".teaser");
  var robotEyes = robot.querySelector(".eyes");

  function el(tag, cls, html) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    return e;
  }
  function scroll() { log.scrollTop = log.scrollHeight; }

  // ---------- text rendering ----------
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  // Small, safe markdown subset: escape first, then **bold**, links, "- " bullets.
  function render(text) {
    var html = esc(text)
      .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
      .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
      .replace(/(^|[\s(])(https?:\/\/[^\s<)]+[^\s<).,!?:;])/g, '$1<a href="$2" target="_blank" rel="noopener">$2</a>');
    return html.replace(/(?:^|\n)((?:[-•] .*(?:\n|$))+)/g, function (m, block) {
      var items = block.trim().split("\n").map(function (l) { return "<li>" + l.replace(/^[-•] /, "") + "</li>"; });
      return "\n<ul>" + items.join("") + "</ul>";
    }).replace(/^\n+|\n+$/g, "");
  }

  // ---------- UI blocks (product cards, enrolment, contact) ----------
  function productCards(items) {
    var wrap = el("div", "cards");
    items.forEach(function (p) {
      var c = el("div", "card");
      c.innerHTML =
        '<div class="img"' + (p.image ? ' style="background-image:url(\'' + esc(p.image) + "')\"" : "") + "></div>" +
        '<div class="body"><span class="k">' + esc(p.kind) + '</span><span class="t">' + esc(p.title) + "</span>" +
        '<span class="p">' + esc(p.price) + (p.compareAt ? "<s>" + esc(p.compareAt) + "</s>" : "") + "</span>" +
        '<div class="row"><a class="btn" target="_blank" rel="noopener" href="' + esc(p.url) + '">View</a>' +
        '<a class="btn primary" target="_blank" rel="noopener" href="' + esc(p.enrolUrl || p.url) + '">' + esc(W.enrolLabel) + "</a></div></div>";
      wrap.appendChild(c);
    });
    return wrap;
  }

  function enrolBox(ui) {
    var box = el("div", "box");
    var p = ui.item;
    box.innerHTML =
      "<span><b>" + esc(p.title) + "</b> · " + esc(p.price) + "</span>" +
      '<div class="row"><a class="btn primary" target="_blank" rel="noopener" href="' + esc(p.enrolUrl || p.url) + '">' + esc(W.enrolLabel) + "</a></div>";
    return box;
  }

  function lastUserText() {
    for (var i = state.messages.length - 1; i >= 0; i--) if (state.messages[i].role === "user") return state.messages[i].content;
    return "";
  }
  function transcript() {
    return state.messages
      .filter(function (m) { return m.content; })
      .slice(-8)
      .map(function (m) { return (m.role === "user" ? "Me: " : "Bot: ") + m.content.replace(/\s+/g, " ").slice(0, 240); })
      .join("\n");
  }

  function contactBox(ui) {
    var box = el("div", "box");
    var q = lastUserText();
    var waText = "Hi " + BRAND.shortName + ", I was chatting on your website" + (q ? ' and asked: "' + q.slice(0, 200) + '"' : "") + ".";
    var mail = "mailto:" + CONTACT.email + "?subject=" + encodeURIComponent("Question from the website chat") +
      "&body=" + encodeURIComponent("Hi " + BRAND.shortName + " team,\n\n" + (q ? q + "\n\n" : "") + "My chat so far:\n" + transcript());
    if (ui.done) {
      box.innerHTML = '<span class="ok">✓ Callback requested</span><span>Thanks! An advisor will WhatsApp or call you shortly. ' +
        "You can also reach us on WhatsApp at " + CONTACT.inLabel + ".</span>";
      return box;
    }
    box.innerHTML =
      "<b>Talk to our team 🙋</b><span>Pick whatever's easiest. We usually reply the same day.</span>" +
      '<div class="grid">' +
      '<a class="btn primary" target="_blank" rel="noopener" href="https://wa.me/' + CONTACT.wa + "?text=" + encodeURIComponent(waText) + '">WhatsApp 💬</a>' +
      '<a class="btn" href="tel:' + esc(CONTACT.inTel) + '">📞 Call ' + esc(CONTACT.inRegion) + "</a>" +
      (CONTACT.usTel ? '<a class="btn" href="tel:' + esc(CONTACT.usTel) + '">📞 Call ' + esc(CONTACT.usRegion) + "</a>" : "") +
      '<a class="btn" href="' + esc(mail) + '">Email ✉️</a></div>' +
      '<button class="btn cb" type="button">📞 Request a callback</button>' +
      '<span style="color:#6E685D;font-size:12px">' + esc(CONTACT.inRegion + " " + CONTACT.inLabel + (CONTACT.usLabel ? " · " + CONTACT.usRegion + " " + CONTACT.usLabel : "") + " · " + CONTACT.email) + "</span>";
    box.querySelector(".cb").onclick = function () {
      var f = el("form", "box");
      f.style.padding = "0";
      f.style.border = "0";
      f.innerHTML =
        '<input name="name" placeholder="Your name" autocomplete="name" required maxlength="80" value="' + esc(contact ? contact.name : "") + '">' +
        '<input name="phone" placeholder="WhatsApp / phone with country code" autocomplete="tel" required maxlength="30" value="' + esc(contact ? contact.phone : "") + '">' +
        '<select name="bestTime"><option value="">Best time to call (optional)</option><option>Morning</option>' +
        "<option>Afternoon</option><option>Evening</option><option>Weekend</option></select>" +
        '<button class="btn primary" type="submit">Request callback</button><span class="msgline"></span>';
      this.replaceWith(f);
      f.querySelector("input").focus();
      f.onsubmit = function (e) {
        e.preventDefault();
        var btn = f.querySelector("button");
        btn.disabled = true;
        // form.name is the form's own name attribute, so look the inputs up explicitly.
        var val = function (n) { return f.elements.namedItem(n).value; };
        var data = { name: val("name"), phone: val("phone"), bestTime: val("bestTime"),
          page: location.pathname + location.search, transcript: transcript(), session: state.session, vid: dtVid() };
        fetch(API("lead"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) })
          .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || "Failed"); }); })
          .then(function () {
            ui.done = true;
            save();
            box.replaceWith(contactBox(ui));
          })
          .catch(function (err) {
            btn.disabled = false;
            f.querySelector(".msgline").textContent = err.message || "Couldn't send. Please try WhatsApp instead.";
          });
      };
    };
    return box;
  }

  // ---------- compulsory WhatsApp number (with country code) ----------
  // [code, country, national number length (0 = 6-13 digits)]
  var CODES = [
    ["+91", "India", 10], ["+1", "USA / Canada", 10], ["+971", "UAE", 9], ["+44", "UK", 10],
    ["+966", "Saudi Arabia", 9], ["+974", "Qatar", 8], ["+968", "Oman", 8], ["+965", "Kuwait", 8],
    ["+973", "Bahrain", 8], ["+65", "Singapore", 8], ["+61", "Australia", 9], ["+64", "New Zealand", 9],
    ["+60", "Malaysia", 0], ["+977", "Nepal", 10], ["+880", "Bangladesh", 10], ["+94", "Sri Lanka", 9],
    ["+49", "Germany", 0], ["+353", "Ireland", 9], ["+27", "South Africa", 9], ["+234", "Nigeria", 10],
    ["+254", "Kenya", 9], ["", "Other (type +code)", 0],
  ];
  function guessCode() {
    try {
      var tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
      if (/^America\//.test(tz)) return "+1";
      if (/^Australia\//.test(tz)) return "+61";
      var byZone = {
        "Asia/Dubai": "+971", "Europe/London": "+44", "Asia/Riyadh": "+966", "Asia/Qatar": "+974",
        "Asia/Muscat": "+968", "Asia/Kuwait": "+965", "Asia/Bahrain": "+973", "Asia/Singapore": "+65",
        "Pacific/Auckland": "+64", "Asia/Kuala_Lumpur": "+60", "Asia/Kathmandu": "+977", "Asia/Dhaka": "+880",
        "Asia/Colombo": "+94", "Europe/Berlin": "+49", "Europe/Dublin": "+353", "Africa/Johannesburg": "+27",
        "Africa/Lagos": "+234", "Africa/Nairobi": "+254",
      };
      if (byZone[tz]) return byZone[tz];
    } catch (e) {}
    return W.defaultCountryCode;
  }
  // Returns "+91 9876543210" style, or null if the number doesn't fit the country.
  function validPhone(code, raw) {
    if (!code) {
      var full = String(raw).replace(/[^\d+]/g, "");
      return /^\+\d{8,15}$/.test(full) ? full : null;
    }
    var digits = String(raw).replace(/\D/g, "").replace(/^0+/, "");
    if (digits.indexOf(code.slice(1)) === 0 && digits.length > 10) digits = digits.slice(code.length - 1); // pasted with code
    var row = CODES.filter(function (c) { return c[0] === code; })[0];
    var len = row ? row[2] : 0;
    if (len ? digits.length !== len : digits.length < 6 || digits.length > 13) return null;
    if (code === "+91" && !/^[6-9]/.test(digits)) return null;
    return code + " " + digits;
  }

  function gateBox(ui) {
    var box = el("div", "box gate");
    if (contact) {
      box.innerHTML = '<span class="ok">✓ Thanks, ' + esc(contact.name.split(" ")[0]) + "!</span>" +
        "<span>Our team may follow up on WhatsApp at " + esc(contact.phone) + ". Ask me anything 👇</span>";
      return box;
    }
    var guess = guessCode();
    var opts = CODES.map(function (c) {
      return '<option value="' + c[0] + '"' + (c[0] === guess ? " selected" : "") + ">" + (c[0] ? c[0] + " " + c[1] : c[1]) + "</option>";
    }).join("");
    box.innerHTML =
      "<b>Before we continue 🙂</b>" +
      "<span>Please share your name and WhatsApp number, so our advisors can send you the syllabus and follow up if you need help.</span>" +
      '<form novalidate><input name="name" placeholder="Your name" autocomplete="name" maxlength="80">' +
      '<div class="ph"><select name="cc" aria-label="Country code">' + opts + "</select>" +
      '<input name="phone" placeholder="WhatsApp number" inputmode="tel" autocomplete="tel-national" maxlength="20"></div>' +
      '<button class="btn primary" type="submit">Continue chatting</button><span class="msgline" role="alert"></span>' +
      '<span class="fine">We save this chat so our team can help you. We never share your number.</span></form>';
    var f = box.querySelector("form");
    var field = function (n) { return f.elements.namedItem(n); };
    field("cc").onchange = function () {
      field("phone").placeholder = this.value ? "WhatsApp number" : "+ country code and number";
    };
    f.onsubmit = function (e) {
      e.preventDefault();
      var line = f.querySelector(".msgline");
      var name = field("name").value.trim();
      var code = field("cc").value;
      var phone = validPhone(code, field("phone").value);
      if (name.length < 2) { line.textContent = "Please enter your name."; return field("name").focus(); }
      if (!phone) {
        line.textContent = code === "+91" ? "Please enter a valid 10-digit Indian mobile number."
          : code ? "That doesn't look like a valid " + code + " number." : "Please type the full number, starting with + and the country code.";
        return field("phone").focus();
      }
      var btn = f.querySelector("button");
      btn.disabled = true;
      line.textContent = "";
      fetch(API("lead"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: name, phone: phone, source: "contact", session: state.session,
          page: location.pathname + location.search, transcript: transcript(), vid: dtVid() }),
      })
        .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || "Failed"); }); })
        .then(function () {
          contact = { name: name, phone: phone };
          storageSet(localStorage, KEY + "-contact", contact);
          ui.done = true;
          refreshUi(ui);
          lockComposer(false);
          input.focus();
        })
        .catch(function (err) {
          btn.disabled = false;
          line.textContent = err.message || "Couldn't save that. Please try again.";
        });
    };
    return box;
  }

  function needsContact() {
    return !contact && state.messages.some(function (m) { return m.role === "user"; });
  }
  function showGate() {
    var pending = state.messages.some(function (m) { return m.role === "ui" && m.ui.type === "gate" && !m.ui.done; });
    if (!pending) addUi({ type: "gate" });
    lockComposer(true);
    var first = log.querySelector(".gate input");
    if (first) setTimeout(function () { first.focus(); }, 50);
  }
  function lockComposer(on) {
    input.disabled = on;
    input.placeholder = on ? "Share your WhatsApp number above to continue" : "Type your message…";
    goBtn.disabled = on || busy || !input.value.trim();
  }

  function uiBlock(ui) {
    if (ui.type === "products") return productCards(ui.items || []);
    if (ui.type === "enrol" || ui.type === "cart_add") return enrolBox(ui);
    if (ui.type === "contact") return contactBox(ui);
    if (ui.type === "gate") return gateBox(ui);
    return el("div");
  }

  // UI blocks are stored as their own entries in the log (role "ui"), so a re-render
  // redraws them without repeating side effects.
  var uiNodes = new Map();
  function addUi(ui) {
    ui.id = ui.id || "u" + Date.now() + Math.random().toString(36).slice(2, 6);
    state.messages.push({ role: "ui", ui: ui });
    save();
    var node = uiBlock(ui);
    uiNodes.set(ui.id, node);
    log.appendChild(node);
    scroll();
    return ui;
  }
  function refreshUi(ui) {
    save();
    var old = uiNodes.get(ui.id);
    if (!old) return;
    var node = uiBlock(ui);
    old.replaceWith(node);
    uiNodes.set(ui.id, node);
  }

  // ---------- messages ----------
  function userBubble(text) {
    var e = el("div", "me", render(text));
    log.appendChild(e);
    scroll();
    return e;
  }
  // A bot turn is a group: robot avatar + one bubble per paragraph.
  function botGroup() {
    var g = el("div", "grp");
    g.appendChild(el("span", "av", robotSVG(false)));
    g.appendChild(el("div", "stack"));
    log.appendChild(g);
    scroll();
    return g;
  }
  function setBot(g, text) {
    var stack = g.querySelector(".stack");
    var parts = String(text).replace(/^\s+/, "").split(/\n{2,}(?![-•] )/).filter(function (s) { return s.trim(); });
    // Reuse existing bubbles so streaming doesn't replay the pop-in animation.
    while (stack.children.length > parts.length) stack.lastChild.remove();
    parts.forEach(function (p, i) {
      var b = stack.children[i] || stack.appendChild(el("div", "b"));
      var html = render(p);
      if (b.innerHTML !== html) b.innerHTML = html;
    });
  }
  function setTyping(g) {
    g.querySelector(".stack").innerHTML = '<div class="b"><span class="typing"><i></i><i></i><i></i></span></div>';
  }
  function botMessage(text) {
    var g = botGroup();
    setBot(g, text);
    return g;
  }
  function rating(m) {
    var r = el("div", "rate");
    ["up", "down"].forEach(function (v) {
      var b = el("button", m.rated === v ? "on" : "", v === "up" ? "👍" : "👎");
      b.type = "button";
      b.title = v === "up" ? "Helpful" : "Not helpful";
      b.onclick = function () {
        if (m.rated) return;
        m.rated = v;
        save();
        b.className = "on";
        fetch(API("feedback"), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ rating: v, question: m.q || "", answer: m.content, page: location.pathname, session: state.session }),
        }).catch(function () {});
      };
      r.appendChild(b);
    });
    return r;
  }
  function chipRow(list) {
    var row = el("div", "chips");
    list.forEach(function (c) {
      var b = el("button", "chip");
      b.type = "button";
      b.textContent = c[0];
      b.onclick = function () { row.remove(); c[1] === "__contact__" ? showContact() : ask(c[1], c[0]); };
      row.appendChild(b);
    });
    return row;
  }
  function showError(text) {
    log.appendChild(el("div", "err")).textContent = text;
    scroll();
  }

  function hasConversation() {
    return state.messages.some(function (m) { return m.role === "user"; });
  }
  function updateFresh() {
    panel.classList.toggle("fresh", !hasConversation());
  }

  function drawAll() {
    log.innerHTML = "";
    uiNodes.clear();
    botMessage(GREETING);
    state.messages.forEach(function (m) {
      if (m.role === "ui") {
        var node = uiBlock(m.ui);
        uiNodes.set(m.ui.id, node);
        log.appendChild(node);
      } else if (m.role === "user") {
        userBubble(m.shown || m.content);
      } else {
        botMessage(m.content);
        if (m.q != null) log.appendChild(rating(m));
      }
    });
    if (!hasConversation()) log.appendChild(chipRow(CHIPS));
    updateFresh();
    lockComposer(needsContact());
    scroll();
  }

  var offeredContact = false;

  function showContact() {
    addUi({ type: "contact", reason: "visitor asked" });
  }

  // Only text turns go to the server; UI entries stay in the browser.
  function apiMessages() {
    return state.messages
      .filter(function (m) { return (m.role === "user" || m.role === "assistant") && m.content; })
      .map(function (m) { return { role: m.role, content: m.content }; });
  }

  function ask(text, shown) {
    text = String(text || "").trim();
    if (!text || busy) return;
    // The first question is free; after that the WhatsApp number is required.
    if (needsContact()) return showGate();
    busy = true;
    goBtn.disabled = true;
    var userMsg = { role: "user", content: text, shown: shown && shown !== text ? shown : undefined };
    state.messages.push(userMsg);
    save();
    updateFresh();
    var mine = userBubble(shown || text);
    var chips = log.querySelector(".log>.chips");
    if (chips) chips.remove();

    var botEl = botGroup();
    setTyping(botEl);
    var reply = "";
    var gotUi = false;
    var needGate = false;

    fetch(API("chat"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ messages: apiMessages(), page: location.pathname + location.search,
        session: state.session, contact: contact || undefined, leadSaved: !!state.leadSaved, vid: dtVid() }),
    })
      .then(function (res) {
        if (!res.ok || !res.body) {
          return res.json().catch(function () { return {}; }).then(function (j) {
            if (j.needContact) needGate = true;
            throw new Error(j.error || "Our assistant is under maintenance and will resume shortly. Meanwhile, you can reach our team directly below.");
          });
        }
        var reader = res.body.getReader();
        var decoder = new TextDecoder();
        var buf = "";
        function handle(evt) {
          if (evt.error) throw new Error(evt.error);
          if (evt.lead) { state.leadSaved = true; save(); } // one lead per conversation
          if (evt.t) {
            reply += evt.t;
            if (reply.trim()) setBot(botEl, reply);
            scroll();
          }
          if (evt.ui) {
            gotUi = true;
            // Keep the text so far above the cards; continue the reply in a fresh group.
            if (reply.trim()) {
              state.messages.push({ role: "assistant", content: reply.trim(), q: text });
              reply = "";
              botEl = botGroup();
              setTyping(botEl);
            }
            addUi(evt.ui);
            log.appendChild(botEl); // keep the typing group last
          }
        }
        function pump() {
          return reader.read().then(function (r) {
            if (r.done) return;
            buf += decoder.decode(r.value, { stream: true });
            var parts = buf.split("\n\n");
            buf = parts.pop();
            parts.forEach(function (p) {
              if (p.indexOf("data: ") !== 0) return;
              var evt;
              try { evt = JSON.parse(p.slice(6)); } catch (e) { return; }
              handle(evt);
            });
            return pump();
          });
        }
        return pump();
      })
      .then(function () {
        reply = reply.trim();
        if (!reply && !gotUi) throw new Error("No reply received. Please try again.");
        if (reply) {
          var m = { role: "assistant", content: reply, q: text };
          state.messages.push(m);
          setBot(botEl, reply);
          botEl.after(rating(m));
        } else {
          botEl.remove();
        }
        save();
        if (!contact) showGate();
      })
      .catch(function (err) {
        if (reply.trim()) {
          state.messages.push({ role: "assistant", content: reply.trim(), q: text });
        } else {
          botEl.remove();
          if (!gotUi) {
            mine.remove();
            state.messages.splice(state.messages.indexOf(userMsg), 1); // let them resend
            updateFresh();
          }
        }
        save();
        if (needGate) showGate();
        else {
          showError((err && err.message) || "Something went wrong.");
          // 11 Dec 2026: never leave a visitor at a dead end - offer WhatsApp/call/email once.
          if (!offeredContact) { offeredContact = true; addUi({ type: "contact", reason: "assistant unavailable" }); }
        }
      })
      .then(function () {
        busy = false;
        goBtn.disabled = input.disabled || !input.value.trim();
        scroll();
      });
  }

  // ---------- open / close ----------
  function setOpen(open) {
    state.open = open;
    save();
    panel.classList.toggle("open", open);
    robot.classList.toggle("hide", open);
    fab.classList.toggle("on", open);
    if (open) {
      hideTeaser();
      badge.classList.remove("on");
      setTimeout(function () { input.focus(); scroll(); }, 200);
    }
  }
  function openWithHop() {
    robot.classList.add("jump");
    setTimeout(function () {
      robot.classList.remove("jump");
      setOpen(true);
    }, 260);
  }

  // The robot's eyes follow the pointer (desktop only, throttled to one frame).
  var eyeFrame = 0;
  document.addEventListener("mousemove", function (e) {
    if (eyeFrame || state.open) return;
    eyeFrame = requestAnimationFrame(function () {
      eyeFrame = 0;
      var r = robot.getBoundingClientRect();
      var dx = e.clientX - (r.left + r.width / 2);
      var dy = e.clientY - (r.top + r.height * 0.35);
      var d = Math.max(Math.sqrt(dx * dx + dy * dy), 1);
      var k = Math.min(d / 220, 1) * 3.2;
      robotEyes.style.transform = "translate(" + ((dx / d) * k).toFixed(2) + "px," + ((dy / d) * k).toFixed(2) + "px)";
    });
  }, { passive: true });

  // ---------- proactive messages (welcome, course page, exit intent) ----------
  var teaserOn = false;
  function hideTeaser() {
    teaser.classList.remove("on");
    teaserOn = false;
  }
  function showTeaser(flag, text, chips) {
    if (teaserOn || state.open || flags[flag] || state.messages.length) return;
    setFlag(flag);
    teaserOn = true;
    teaser.querySelector("p").textContent = text;
    var row = teaser.querySelector(".chips");
    row.innerHTML = "";
    chips.forEach(function (c) {
      var b = el("button", "chip");
      b.type = "button";
      b.textContent = c[0];
      b.onclick = function () {
        hideTeaser();
        if (c[1] === "__dismiss__") return;
        if (c[1].indexOf("http") === 0) return window.open(c[1], "_blank", "noopener");
        // The teaser becomes the first bot message, so the conversation reads naturally.
        state.messages.push({ role: "assistant", content: text });
        save();
        setOpen(true);
        drawAll();
        c[1] === "__contact__" ? showContact() : ask(c[1], c[0]);
      };
      row.appendChild(b);
    });
    teaser.classList.add("on");
    badge.classList.add("on");
  }
  teaser.querySelector(".x").onclick = hideTeaser;

  var path = location.pathname;
  var onCoursePage = COURSE_PAGE.test(path);
  if (onCoursePage) {
    setTimeout(function () {
      showTeaser("course:" + path,
        W.teasers.course,
        [["Yes, show me 📘", "Show me the syllabus, fees and EMI options for this course"], ["Not now", "__dismiss__"]]);
    }, 20000);
  }
  setTimeout(function () {
    if (storageGet(localStorage, KEY + "-welcomed")) return;
    storageSet(localStorage, KEY + "-welcomed", true);
    showTeaser("welcome",
      W.teasers.welcome,
      [["Help me choose 🎓", "Help me choose the right course"], ["Free masterclass 🎟️", "Tell me about your free masterclass / webinar"],
        ["Just browsing 👀", "__dismiss__"]]);
  }, 8000);
  if (window.matchMedia && window.matchMedia("(pointer:fine)").matches) {
    document.addEventListener("mouseout", function (e) {
      if (e.relatedTarget || e.clientY > 0) return;
      showTeaser("exit",
        W.teasers.exit,
        [["Yes, show me 📲", "What are the syllabus, fees and next batch date?"], ["Chat on WhatsApp 💬", "https://wa.me/" + CONTACT.wa],
          ["No, thanks", "__dismiss__"]]);
    });
  }

  // ---------- wiring ----------
  form.addEventListener("submit", function (e) {
    e.preventDefault();
    var v = input.value;
    input.value = "";
    input.style.height = "";
    goBtn.disabled = true;
    ask(v);
  });
  input.addEventListener("keydown", function (e) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (input.value.trim()) form.requestSubmit();
    }
  });
  input.addEventListener("input", function () {
    input.style.height = "";
    input.style.height = Math.min(input.scrollHeight, 110) + "px";
    goBtn.disabled = busy || input.disabled || !input.value.trim();
  });
  robot.addEventListener("click", openWithHop);
  fab.addEventListener("click", function () { setOpen(false); });
  $(".close").addEventListener("click", function () { setOpen(false); });
  $(".human").addEventListener("click", showContact);
  $(".reset").addEventListener("click", function () {
    if (busy) return;
    state.messages = [];
    state.leadSaved = false;
    state.session = newSession(); // a new conversation row; the number stays known
    save();
    drawAll();
  });

  // A host-page button in the same corner (brand widget.avoidSelector, e.g. a "Find my course" button):
  // when it's showing, lift the robot, close button, teaser and window above it.
  function avoidFinder() {
    var f = W.avoidSelector ? document.querySelector(W.avoidSelector) : null;
    var lift = 0;
    // (offsetParent is always null for position:fixed, so test the box and style instead)
    var cs = f && getComputedStyle(f);
    if (f && cs.display !== "none" && cs.visibility !== "hidden" && Number(cs.opacity) > 0) {
      var r = f.getBoundingClientRect();
      var sameSide = POSITION === "right" ? r.left > window.innerWidth / 2 : r.right < window.innerWidth / 2;
      if (sameSide && r.height) lift = Math.round(window.innerHeight - r.top) + 4;
    }
    robot.style.bottom = lift ? lift + "px" : "";
    fab.style.bottom = lift ? lift + 10 + "px" : "";
    teaser.style.bottom = lift ? lift + 116 + "px" : "";
    panel.style.bottom = lift ? lift + 82 + "px" : "";
    panel.style.height = lift ? "min(640px, calc(100vh - " + (lift + 110) + "px))" : "";
  }
  // The finder button appears a few seconds after load, so keep checking for a while.
  var finderChecks = 0;
  var finderTimer = setInterval(function () {
    avoidFinder();
    if (++finderChecks >= 20) clearInterval(finderTimer);
  }, 1000);
  avoidFinder();
  window.addEventListener("resize", avoidFinder);

  drawAll();
  setOpen(!!state.open);
})();
