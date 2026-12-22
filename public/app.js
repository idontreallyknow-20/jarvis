"use strict";
/* ================================================================
   0. helpers and the saved store
   ================================================================ */
const $ = (s, r = document) => r.querySelector(s);
const now = () => Date.now();
const uid = () => Math.random().toString(36).slice(2, 9) + now().toString(36).slice(-4);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const mark = role => el("span", "mark " + (role === "user" ? "u" : "j"));

const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
};
const DEFAULT_BRIDGE = "http://localhost:8787";
const list = v => Array.isArray(v) ? v : [];

// what this browser keeps. Demo memories never go in here.
const store = {
  cfg: { key: "", brain: "local", model: "claude-opus-5-6", bridge: DEFAULT_BRIDGE, speak: true, voice: "", bridgeSeen: false, ...LS.get("jarvis.cfg", {}) },
  memories: list(LS.get("jarvis.memories", [])),   // {id,text,role,topics[],ts}
  links: list(LS.get("jarvis.links", [])),         // {a,b,strength}
  chat: list(LS.get("jarvis.chat", [])),           // {role:'user'|'assistant', content}
  saveCfg() { LS.set("jarvis.cfg", this.cfg); },
  saveMem() { LS.set("jarvis.memories", this.memories); LS.set("jarvis.links", this.links); },
  saveChat() { LS.set("jarvis.chat", this.chat.slice(-40)); }
};

const toast = (() => { let t; return (msg, ms = 2600) => { const e = $("#toast"); e.textContent = msg; e.classList.add("show"); clearTimeout(t); t = setTimeout(() => e.classList.remove("show"), ms); }; })();
function timeAgo(ts) { const s = (now() - ts) / 1000; if (s < 60) return "just now"; if (s < 3600) return Math.floor(s / 60) + " min ago"; if (s < 86400) return Math.floor(s / 3600) + " h ago"; const d = Math.floor(s / 86400); return d + (d === 1 ? " day ago" : " days ago"); }

/* ================================================================
   1. voice: Web Speech in, speechSynthesis out
   ================================================================ */
const Voice = (() => {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let rec = null, listening = false, onFinal = null;
  if (SR) { rec = new SR(); rec.continuous = false; rec.interimResults = true; rec.lang = "en-US"; }
  function start(cb) {
    if (!rec) return false;
    onFinal = cb; try { rec.start(); } catch {} return true;
  }
  function stop() { if (rec) try { rec.stop(); } catch {} }
  if (rec) {
    rec.onstart = () => { listening = true; App.setState("listening"); };
    rec.onend = () => { listening = false; if (App.state === "listening") App.setState("idle"); };
    rec.onerror = e => {
      listening = false;
      if (e.error === "no-speech" || e.error === "aborted") return;
      toast(e.error === "not-allowed" || e.error === "service-not-allowed"
        ? "Microphone access is blocked. Allow it in your browser, or type instead."
        : "Microphone error: " + e.error, 4200);
    };
    rec.onresult = e => {
      let interim = "", final = "";
      for (let i = e.resultIndex; i < e.results.length; i++) { const r = e.results[i]; if (r.isFinal) final += r[0].transcript; else interim += r[0].transcript; }
      $("#input").value = (final || interim).trim();
      if (final && onFinal) onFinal(final.trim());
    };
  }
  let voices = [];
  const canSpeak = "speechSynthesis" in window;
  function loadVoices() {
    voices = speechSynthesis.getVoices() || [];
    const sel = $("#cfgVoice");
    sel.replaceChildren(new Option("System default", ""), ...voices.map(v => new Option(`${v.name} (${v.lang})`, v.name)));
    sel.value = store.cfg.voice || "";
  }
  if (canSpeak) { speechSynthesis.onvoiceschanged = loadVoices; loadVoices(); }
  function pickVoice() {
    if (!voices.length) voices = speechSynthesis.getVoices() || [];
    if (store.cfg.voice) { const v = voices.find(x => x.name === store.cfg.voice); if (v) return v; }
    return voices.find(v => /daniel|arthur|george|male.*en-GB/i.test(v.name)) || voices.find(v => /en-GB/i.test(v.lang)) || voices[0];
  }
  // returns true if speech was queued (the utterance then drives the state back to idle)
  function speak(text) {
    if (!store.cfg.speak || !canSpeak || !text) return false;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    const v = pickVoice(); if (v) u.voice = v; u.rate = 1.02; u.pitch = 0.95;
    let begun = false;
    const done = () => { begun = true; if (App.state === "speaking" || App.state === "thinking") App.setState("idle"); };
    u.onstart = () => { begun = true; App.setState("speaking"); }; u.onend = done; u.onerror = done;
    u.onboundary = () => Graph.beat();              // the dial pulses once per spoken word
    speechSynthesis.speak(u);
    setTimeout(() => { if (!begun) done(); }, 4000); // some systems have no voice and never say so
    return true;
  }
  function shutUp() { if (canSpeak) speechSynthesis.cancel(); }
  return { start, stop, speak, shutUp, get listening() { return listening; }, get supported() { return !!rec; } };
})();

/* ================================================================
   2. back ends
      Talk   local bridge /talk (your Claude subscription, no key), the default
             or the Anthropic API (only with a console key)
      Build  local bridge /build (Claude Code edits files)
      Demo   demo.js, in this page, when none of those is set up
   ================================================================ */
const bridgeBase = () => (store.cfg.bridge || DEFAULT_BRIDGE).replace(/\/+$/, "");
const OFFLINE_HELP = "The bridge isn't answering. In a terminal, run  node bridge/server.mjs  and leave it open, then try again.";
const setOffline = v => { if (v) document.body.dataset.bridge = "offline"; else delete document.body.dataset.bridge; };

async function bridgePost(path, body) {
  let res;
  try { res = await fetch(bridgeBase() + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); }
  catch { setOffline(true); throw new Error(OFFLINE_HELP); }
  if (!res.ok) { let d = ""; try { d = (await res.json()).error || ""; } catch {} throw new Error(`Bridge ${res.status}: ${d || res.statusText}`); }
  store.cfg.bridgeSeen = true; store.saveCfg();
  return res.json();
}
// Talk through YOUR subscription: the bridge runs the `claude` CLI (no API key).
const askBridgeTalk = async (prompt, history) => (await bridgePost("/talk", { prompt, history, model: store.cfg.model })).reply || "…";
// Build through the local bridge: Claude Code edits files.
const askBridge = async prompt => { const d = await bridgePost("/build", { prompt }); return d.summary || d.result || "Done."; };

// Talk through a console.anthropic.com API key (optional alternative).
async function askClaude(userText, history) {
  const cfg = store.cfg;
  if (!cfg.key) throw new Error("No API key saved. Press Connect Claude to add one, or switch to Local Claude in Settings.");
  const body = {
    model: cfg.model, max_tokens: 4096,
    // spoken small talk: keep thinking light (a saved Haiku 4.5 doesn't take the effort setting)
    ...(/haiku-4/.test(cfg.model) ? {} : { output_config: { effort: "low" } }),
    system: "You are JARVIS, a witty, precise personal AI assistant in the spirit of Tony Stark's assistant. Replies are spoken aloud, so be concise (1–4 sentences), natural, and lightly urbane. Address the user as 'sir' occasionally but sparingly. No markdown, lists, or emoji, just spoken prose.",
    messages: [...history.map(m => ({ role: m.role, content: m.content })), { role: "user", content: userText }]
  };
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": cfg.key, "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" },
    body: JSON.stringify(body)
  });
  if (!res.ok) { let d = ""; try { d = (await res.json()).error?.message || ""; } catch {} throw new Error(`Anthropic ${res.status}: ${d || res.statusText}`); }
  const data = await res.json();
  if (data.stop_reason === "refusal") throw new Error("Claude declined to answer that one. Try rephrasing.");
  return (data.content || []).filter(b => b.type === "text").map(b => b.text).join(" ").trim() || "…";
}

/* ================================================================
   3. the app
   ================================================================ */
const App = (() => {
  const asked = new Set();                         // suggestions already used in this visit
  let state = "idle", demo = null, turn = 0;        // demo: null, or {memories, links} held only in this page
  const body = document.body, transcriptEl = $("#transcript");
  const isLocalPage = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  const mem = () => demo || store;
  const mode = () => body.dataset.mode;
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  function setState(s) {
    state = s; body.dataset.state = s; Graph.setState(s);
    const word = { listening: "Listening", speaking: "Speaking", thinking: demo ? "Searching" : mode() === "build" ? "Building" : "Thinking" }[s];
    const cta = $("#orbCta"); cta.replaceChildren(word || (Voice.supported ? el("i", "", "Tap to ") : "Type below"));
    if (!word && Voice.supported) cta.append("talk", el("small", "", "or press Space")); // a tiny dial shows only "Talk"
    $("#statusText").textContent = word || "";
    $("#mic").classList.toggle("live", s === "listening");
    $("#send").disabled = s === "thinking";
  }

  /* ---- which brain is in use, said plainly under the message box ---- */
  function paintBrain() {
    const t = $("#brainText"), b = $("#connectBtn"), say = (strong, rest) => t.replaceChildren(el("strong", "", strong), " " + rest);
    b.hidden = false; b.textContent = "Connect Claude";
    if (demo && mode() === "build") say("Build needs the bridge,", "because it edits files on your own computer.");
    else if (demo) say("Demo.", "Sample memories and a word search, not an AI model. Nothing is saved.");
    else if (mode() === "talk" && store.cfg.brain === "api") {
      if (store.cfg.key) { say("Connected", "with your API key. Memories stay in this browser."); b.hidden = true; }
      else say("No API key saved.", "Add one to talk.");
    }
    else if (body.dataset.bridge === "offline") say("Bridge offline.", "Start it to talk. Your saved memories are still here.");
    else if (store.cfg.bridgeSeen) { say("Local Claude.", "Memories stay in this browser."); b.hidden = true; }
    else say("Not connected.", "These are the memories saved in this browser.");
    $("#introText").textContent = demo || store.memories.length
      ? "Everything said becomes a point in this graph, joined to the memories it shares words with. Turn it, open one, or ask about it."
      : "Your memory is empty. Say something and it becomes the first point in the graph.";
    $("#wipeMem").textContent = demo ? "Start the demo over" : "Delete all memories";
    const v = $("#voiceToggle"); v.textContent = store.cfg.speak ? "Voice on" : "Voice off"; v.setAttribute("aria-pressed", store.cfg.speak);
  }

  function clearTalk() { transcriptEl.replaceChildren(); body.classList.remove("chatting"); }
  function startDemo() {
    turn++; asked.clear(); const memories = Demo.samples(); demo = { memories, links: Memory.linkAll(memories) };
    clearTalk(); openPanel(false); Graph.load(demo.memories, demo.links, { intro: true }); refresh();
  }
  function startLive() {
    turn++; demo = null;
    clearTalk(); openPanel(false);
    // memories saved before links were kept: rebuild the links once
    if (!store.links.length && store.memories.length > 1) { store.links = Memory.linkAll(store.memories); store.saveMem(); }
    Graph.load(store.memories, store.links, { intro: true });
    store.chat.slice(-8).forEach(m => addMsg(m.role === "user" ? "user" : "jarvis", m.content));
    refresh();
  }
  function refresh() { setState(state === "thinking" || state === "speaking" ? "idle" : state); renderPresets(); paintBrain(); paintAll(); layout(); }

  // Is the bridge up? On the hosted site this only runs once the bridge has worked before, or
  // when you press Connect, so a first visit never triggers a "local network" permission prompt.
  async function probe() {
    try { const r = await fetch(bridgeBase() + "/health"); if (!r.ok) throw 0; const d = await r.json(); if (!d.ok) throw 0; }
    catch { setOffline(true); return false; }
    setOffline(false); store.cfg.bridgeSeen = true; store.saveCfg(); return true;
  }
  async function chooseBrain() {
    if (store.cfg.brain === "api" && store.cfg.key) return startLive();
    const kept = store.memories.length > 0;
    if (kept) startLive();
    if (store.cfg.brain !== "api" && (isLocalPage || store.cfg.bridgeSeen)) {
      const slow = kept ? null : setTimeout(startDemo, 700), up = await probe();
      clearTimeout(slow);
      if (up) { if (demo || !kept) startLive(); else paintBrain(); toast("Connected to your local Claude.", 3000); return; }
      if (demo) return paintBrain();
    }
    if (kept) paintBrain(); else startDemo();
  }

  /* ---- conversation ---- */
  function addMsg(role, text, opt = {}) {
    body.classList.add("chatting");
    const d = el("div", `msg ${role}${opt.err ? " err" : ""}`), p = el("p", "", text);
    p.prepend(el("span", "sr-only", role === "user" ? "You: " : "JARVIS: "));
    d.append(mark(role), p);
    if (opt.note) {
      const how = el("div", "how", opt.note + " ");
      if (opt.used?.length) { const b = el("button", "linkbtn", opt.used.length > 1 ? "Show the first one" : "Show it in the graph"); b.type = "button"; b.onclick = () => openMemory(opt.used[0].id); how.append(b); }
      d.append(how);
    }
    transcriptEl.append(d); layout(); transcriptEl.scrollTop = transcriptEl.scrollHeight;
  }

  // keep a memory, link it by the shared rules, show it
  function remember(text, role, extra) {
    const m = { id: uid(), text, role, topics: extra?.topics || Memory.extractTopics(text), ts: now(), ...extra };
    const at = mem(); at.memories.push(m);
    const made = Memory.linkOne(at.memories, at.memories.length - 1, at.links);
    Graph.add(m, made);
    if (!demo) store.saveMem();
    paintAll();
    return m;
  }

  async function handle(text) {
    text = (text || "").trim(); if (!text) return;
    if (state === "thinking") { toast("Still working on the last one."); return; }
    Voice.shutUp();
    if (demo && mode() === "build") { openConnect("Build mode edits files on your computer, so it needs the bridge running."); return; }
    if (panelOpen() && innerWidth <= 1080) openPanel(false); else if (oneOpen()) showAll();
    addMsg("user", text); asked.add(text); renderPresets();
    if (demo) return answerDemo(text);

    const priorChat = store.chat.slice(-12);         // history BEFORE this turn
    // light the memories that are about to be sent along with the question
    const sent = mode() === "talk" ? priorChat.map(c => store.memories.findLast(m => m.text === c.content)?.id).filter(Boolean) : [];
    store.chat.push({ role: "user", content: text });
    remember(text, "user"); setState("thinking"); Graph.recall(sent);
    const mine = turn;
    try {
      let reply; const m = mode();
      if (m === "build") reply = await askBridge(text);
      else if (store.cfg.brain === "api") reply = await askClaude(text, priorChat);
      else reply = await askBridgeTalk(text, priorChat);
      if (m === "build" || store.cfg.brain !== "api") setOffline(false);
      store.chat.push({ role: "assistant", content: reply }); store.saveChat();
      if (mine !== turn) { keepQuietly(reply); return; }
      addMsg("jarvis", reply); remember(reply, "jarvis"); paintBrain();
      if (!Voice.speak(reply)) setState("idle");
    } catch (err) {
      store.chat.pop();                              // keep history strictly user/assistant pairs
      if (mine !== turn) return;
      addMsg("jarvis", String(err.message || err), { err: true });
      setState("idle"); paintBrain();
    }
  }
  // the view changed to the demo while Claude was answering: save the reply without drawing it
  function keepQuietly(text) {
    store.memories.push({ id: uid(), text, role: "jarvis", topics: Memory.extractTopics(text), ts: now() });
    Memory.linkOne(store.memories, store.memories.length - 1, store.links); store.saveMem();
  }

  async function answerDemo(text) {
    const mine = turn, before = [...demo.memories];
    const m = remember(text, "user", { asked: Demo.isQuestion(text) });
    const near = Graph.neighbours(m.id).filter(k => !k.mem.asked && !k.mem.reply);
    const a = Demo.answer(text, before, near);
    setState("thinking"); Graph.recall(a.used.map(u => u.id));
    await wait(a.used.length ? 900 : 450);           // long enough to watch the memories light up
    if (mine !== turn) return;
    addMsg("jarvis", a.text, { note: a.note + " No AI model was used.", used: a.used });
    remember(a.text, "jarvis", { reply: true, topics: a.topics });
    if (!Voice.speak(a.text)) setState("idle");
  }

  function setMode(m) {
    body.dataset.mode = m;
    $("#mTalk").setAttribute("aria-pressed", m === "talk"); $("#mBuild").setAttribute("aria-pressed", m === "build");
    $("#input").placeholder = m === "build" ? "Describe a change" : "Say or type something";
    renderPresets(); paintBrain(); layout();
    if (state === "idle") setState("idle");
  }

  function renderPresets() {
    const same = s => [s, s];
    const demoTalk = ["When do the tomatoes need water?", "What goes on the canoe trip list?", "The canoe needs a new paddle."].map(same);
    const talk = [["Status report", "Give me a brief status report."], ["What's on my mind?", "Summarise what we've talked about recently."], ["Wind down", "Any loose ends I should remember for later?"]];
    const build = [["Add a subscribe section", "Add a clean email subscribe section to the Daily Brief HQ homepage with a heading, one-line pitch, email input, and subscribe button. Keep the existing styling."], ["Draft this week's issue", "Generate a draft of this week's Daily Brief HQ newsletter issue as a new markdown file with 3 short curated items and intro."], ["Add a dark mode toggle", "Add a dark mode toggle to the Daily Brief HQ site that persists in localStorage."]];
    $("#presets").replaceChildren(...(mode() === "build" ? build : demo ? demoTalk : talk).filter(p => !asked.has(p[1])).map(([label, cmd]) => { const b = el("button", "", label); b.type = "button"; if (cmd !== label) b.title = cmd; b.onclick = () => handle(cmd); return b; }));
  }

  function toggleListen() {
    if (!Voice.supported) { toast("This browser can't listen. Type instead, or use Chrome or Edge.", 3600); $("#input").focus(); return; }
    if (Voice.listening) Voice.stop();
    else { Voice.shutUp(); Voice.start(t => { Voice.stop(); $("#input").value = ""; handle(t); }); }
  }

  /* ---- memory panel ---- */
  const panelOpen = () => body.classList.contains("panelopen"), oneOpen = () => !$("#paneOne").hidden;
  let backTo = null;
  function openPanel(on) {
    if (on === panelOpen()) return;
    if (on) backTo = document.activeElement;
    body.classList.toggle("panelopen", on); $("#memToggle").setAttribute("aria-pressed", on);
    if (!on) { showAll(); search(""); if ($("#memhud").contains(document.activeElement)) (backTo?.isConnected && backTo !== body ? backTo : $("#memToggle")).focus(); }
    layout();
  }
  function toggleMemory() { const on = !panelOpen(); openPanel(on); if (on) { paintAll(); $("#memTitle").focus(); } }
  function showAll() { $("#paneAll").hidden = false; $("#paneOne").hidden = true; $("#memTitle").textContent = "Memory"; Graph.select(null); }
  const reason = k => { const r = el("span", "r"); if (k.words.length) { r.append(k.words.length > 1 ? "Shared words: " : "Shared word: ", el("b", "", k.words.join(", "))); } else r.append("Said one after the other"); return r; };
  const row = (m, extra) => { const li = el("li"), b = el("button"); b.type = "button"; b.append(mark(m.role), el("span", "t", m.text)); if (extra) b.append(extra); b.onclick = () => openMemory(m.id); li.append(b); return li; };
  function openMemory(id) {
    const m = mem().memories.find(x => x.id === id); if (!m) return;
    openPanel(true); Graph.select(id);
    $("#paneAll").hidden = true; $("#paneOne").hidden = false;
    $("#memTitle").textContent = m.sample ? "Sample memory" : "Memory";
    $("#oneWho").replaceChildren(mark(m.role), (m.role === "user" ? "You said" : "JARVIS said") + (m.sample ? "" : ", " + timeAgo(m.ts)));
    $("#oneText").textContent = m.text; $("#oneText").scrollTop = 0;
    const kin = Graph.neighbours(id);
    $("#oneCount").textContent = kin.length ? `Linked to ${plural(kin.length, "memory", "memories")}` : "Not linked yet";
    $("#oneLinks").replaceChildren(...kin.map(k => row(k.mem, reason(k)))); $("#oneLinks").scrollTop = 0;
    $("#memTitle").focus({ preventScroll: true });
  }
  function paintAll() {
    const { memories, links } = mem(), s = Memory.stats(memories, links), term = $("#memSearch").value.trim().toLowerCase();
    $("#memCount").textContent = (demo ? "Demo: " : "") + plural(s.nodes, "memory", "memories") + ", " + plural(s.links, "link", "links");
    $("#topicCloud").replaceChildren(...s.counts.slice(0, 10).map(([t, n]) => { const b = el("button", "", t); b.type = "button"; b.append(el("span", "", n)); b.setAttribute("aria-pressed", t === term); b.onclick = () => search(t === term ? "" : t); return b; }));
    const hit = memories.filter(m => !term || m.text.toLowerCase().includes(term) || (m.topics || []).some(t => t.includes(term))).reverse();
    $("#memList").replaceChildren(...(hit.length ? hit.slice(0, 200).map(m => row(m)) : [el("li", "none", term ? `Nothing mentions “${term}”.` : "Nothing yet. Say something.")]));
    $("#wipeMem").disabled = !memories.length;
  }
  function search(t) { $("#memSearch").value = t; Graph.highlight(t); paintAll(); }
  function purgeMemory() {
    if (demo) { startDemo(); toast("The demo is back to its sample memories."); return; }
    if (!confirm("Delete every saved memory and the conversation history? This can't be undone.")) return;
    turn++; store.memories = []; store.links = []; store.chat = []; store.saveMem(); store.saveChat();
    clearTalk(); Graph.load([], []); search(""); refresh(); toast("All memories deleted.");
  }

  /* ---- hover card: what a memory says, or why two are linked ---- */
  const tip = $("#memtip"), brief = t => t.length > 180 ? t.slice(0, 177) + "…" : t;
  let tipFor = null;
  function onHover(n, l, x, y) {
    const it = n || l; if (!it) { tip.style.opacity = 0; tipFor = null; return; }
    if (it !== tipFor) {
      tipFor = it; const line = m => { const p = el("p"); p.append(mark(m.role), el("span", "", brief(m.text))); return p; };
      if (n) tip.replaceChildren(line(n.mem), el("span", "r", plural(n.deg, "link", "links") + (n.mem.sample ? ", sample memory" : ", " + timeAgo(n.mem.ts))));
      else tip.replaceChildren(reason(l), line(l.a.mem), line(l.b.mem));
    }
    const w = tip.offsetWidth, h = tip.offsetHeight;
    tip.style.transform = `translate(${Math.round(Math.max(8, Math.min(x + 18, innerWidth - w - 8)))}px,${Math.round(y + 22 + h > innerHeight - 8 ? y - h - 14 : y + 22)}px)`;
    tip.style.opacity = 1;
  }

  /* ---- the part of the window the graph may use ---- */
  function region() {
    const w = innerWidth, h = innerHeight;
    if (w <= 760) { const top = 54, end = panelOpen() ? h * .44 : $("#dock").offsetTop; return { x: 0, y: top, w, h: Math.max(140, end - top) }; }
    const left = panelOpen() && w <= 1080 ? 0 : $("#dock").offsetWidth, right = panelOpen() ? 360 : 0;
    return { x: left, y: 56, w: w - left - right, h: h - 56 - 40 };
  }
  const layout = () => Graph.setRegion(region());

  /* ---- dialogs ---- */
  const conDlg = $("#connect"), setDlg = $("#settings");
  const dialogOpen = () => conDlg.open || setDlg.open;
  function openConnect(why) {
    $("#conKey").value = ""; $("#conKeySay").textContent = ""; $("#conDemo").hidden = !!demo;
    const s = $("#conSay"); s.className = "say"; s.textContent = why || "";
    conDlg.showModal();
  }
  async function connectBridge() {
    const b = $("#conBridge"), s = $("#conSay"); b.disabled = true; s.className = "say"; s.textContent = `Looking for the bridge at ${bridgeBase()}`;
    const up = await probe(); b.disabled = false;
    if (!up) { s.className = "say bad"; s.textContent = `Nothing answered at ${bridgeBase()}. Check that the terminal says “listening”, then press Connect again.`; if (!demo) paintBrain(); return; }
    store.cfg.brain = "local"; store.saveCfg(); conDlg.close(); goLive("Connected to your local Claude.");
  }
  function goLive(msg) {
    if (demo) { startLive(); msg += store.memories.length ? " Your saved memories are back." : " The samples are gone and your own memory starts empty."; } else paintBrain();
    toast(msg, 4600); $("#input").focus();
  }
  function useKey(e) {
    e.preventDefault(); const key = $("#conKey").value.trim();
    if (!/^sk-ant-/.test(key)) { $("#conKeySay").textContent = "Anthropic keys start with sk-ant-. Copy the whole key from console.anthropic.com."; $("#conKey").focus(); $("#conKeySay").scrollIntoView({ block: "nearest" }); return; }
    store.cfg.key = key; store.cfg.brain = "api"; store.saveCfg(); $("#conKey").value = ""; conDlg.close(); setMode("talk"); goLive("Key saved in this browser.");
  }
  function openSettings() {
    const c = store.cfg;
    $("#cfgBrain").value = c.brain || "local"; $("#cfgKey").value = c.key || ""; $("#cfgModel").value = c.model; $("#cfgBridge").value = c.bridge;
    $("#cfgSpeak").checked = !!c.speak; $("#cfgVoice").value = c.voice || "";
    if (!$("#cfgModel").value) $("#cfgModel").value = "claude-opus-5-6";
    setDlg.showModal();
  }
  function saveSettings(e) {
    e.preventDefault();
    const bridge = $("#cfgBridge").value.trim() || DEFAULT_BRIDGE;
    if (!/^https?:\/\/[^\s/]+/i.test(bridge)) { toast("The bridge address should look like http://localhost:8787"); $("#cfgBridge").focus(); return; }
    const brain = $("#cfgBrain").value, key = $("#cfgKey").value.trim();
    Object.assign(store.cfg, { brain, key, model: $("#cfgModel").value, bridge, speak: $("#cfgSpeak").checked, voice: $("#cfgVoice").value });
    if (!store.cfg.speak) Voice.shutUp();
    store.saveCfg(); setDlg.close();
    if (demo && brain === "api" && key) goLive("Settings saved."); else { paintBrain(); toast(brain === "api" && key && !/^sk-ant-/.test(key) ? "Saved, but that doesn't look like an Anthropic key. They start with sk-ant-." : "Settings saved.", 3600); }
  }

  function boot() {
    Graph.init($("#stage"), { orb: $("#orb"), labels: $("#labels"), region, onHover, onSelect: m => { if (m) openMemory(m.id); else if (oneOpen()) openPanel(false); } });
    $("#orb").onclick = $("#mic").onclick = toggleListen;
    $("#composer").addEventListener("submit", e => { e.preventDefault(); const v = $("#input").value.trim(); if (v && state !== "thinking") $("#input").value = ""; handle(v); });
    $("#mTalk").onclick = () => setMode("talk");
    $("#mBuild").onclick = () => setMode("build");
    $("#memToggle").onclick = toggleMemory;
    $("#memClose").onclick = () => openPanel(false);
    $("#oneBack").onclick = () => { showAll(); $("#memTitle").focus(); };
    $("#memSearch").addEventListener("input", e => { Graph.highlight(e.target.value); paintAll(); });
    $("#wipeMem").onclick = purgeMemory;
    $("#voiceToggle").onclick = () => { store.cfg.speak = !store.cfg.speak; store.saveCfg(); if (!store.cfg.speak) Voice.shutUp(); paintBrain(); };

    $("#connectBtn").onclick = () => openConnect();
    $("#conClose").onclick = () => conDlg.close();
    $("#conDemo").onclick = () => { conDlg.close(); startDemo(); };
    $("#conBridge").onclick = connectBridge;
    $("#conKeyForm").addEventListener("submit", useKey);
    $("#conCopy").onclick = async () => { try { await navigator.clipboard.writeText($("#conCmd").textContent); $("#conCopy").textContent = "Copied"; } catch { getSelection().selectAllChildren($("#conCmd")); $("#conCopy").textContent = "Selected"; } setTimeout(() => $("#conCopy").textContent = "Copy", 1800); };
    $("#settingsBtn").onclick = openSettings;
    $("#cfgClose").onclick = () => setDlg.close();
    $("#cfgForm").addEventListener("submit", saveSettings);
    for (const d of [conDlg, setDlg]) d.addEventListener("pointerdown", e => { if (e.target !== d) return; const r = d.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) d.close(); });

    // keyboard: Space = talk, M = memory, Esc = close or stop
    addEventListener("keydown", e => {
      if (dialogOpen()) return;                      // the dialog handles its own Esc
      if (e.key === "Escape") {
        Voice.shutUp(); if (Voice.listening) Voice.stop(); if (state === "speaking") setState("idle");
        openPanel(false); return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const a = document.activeElement, tag = a?.tagName || "";
      if (/^(INPUT|SELECT|TEXTAREA)$/.test(tag) || a?.isContentEditable) return;
      if (e.code === "Space" && !e.repeat && !/^(BUTTON|A)$/.test(tag)) { e.preventDefault(); toggleListen(); }
      else if (e.key === "m" || e.key === "M") toggleMemory();
    });

    setState("idle"); setMode("talk"); chooseBrain();
    document.fonts?.ready.then(layout);
  }

  return { boot, setState, get state() { return state; }, handle };
})();

App.boot();
