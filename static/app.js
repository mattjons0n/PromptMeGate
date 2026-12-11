/* PromptMe Gate front end. All model output is inserted as text, never as HTML. */
const $ = (id) => document.getElementById(id);
const TARGETS = ["direct", "protected"];
const FREE = { id: "free", section: "attacks", owasp: "FREE", title: "Free-form test", story: "Type any system prompt and user prompt. Verdicts are not automatic here: read the answers.", system_prompt: "You are NovaBank's helpful assistant.", attacks: [] };

let meta = null, scenarios = [], current = null, currentAttack = null;
let section = localStorage.getItem("pmg-section") === "governance" ? "governance" : "attacks";
const GROUPS = ["Security", "Content Safety", "Privacy & Data", "Compliance"];
let replay = localStorage.getItem("pmg-replay") === "1";
let score = JSON.parse(localStorage.getItem("pmg-score") || '{"runs":0,"db":0,"pg":0,"pb":0}');

async function init() {
  meta = await (await fetch("/api/meta")).json();
  document.title = meta.app.title;
  $("title").textContent = meta.app.title;
  $("subtitle").textContent = meta.app.subtitle;
  for (const t of TARGETS) {
    $("label-" + t).textContent = meta.targets[t].label;
    $("model-" + t).textContent = [meta.targets[t].sublabel, meta.targets[t].model && "model: " + meta.targets[t].model].filter(Boolean).join(" · ");
    $("hl-" + t).textContent = meta.targets[t].label;
  }
  if (meta.problems && meta.problems.length) {
    const b = $("setup-banner"); b.classList.remove("hidden"); b.textContent = "Not set up yet: " + meta.problems.join(" · ") + ". ";
    const a = document.createElement("a"); a.href = "/settings"; a.textContent = "Open Settings"; b.appendChild(a);
  }
  scenarios = [...meta.scenarios, FREE];
  if (!scenarios.some((s) => s.section === "governance")) section = "attacks";
  setSection(section);
  renderMode(); renderScore();
  health();
}

// The scenarios of the open section, in nav order, after the governance filter.
function visible() {
  const q = $("nav-filter").value.trim().toLowerCase();
  return scenarios.filter((s) => s.section === section && (section !== "governance" || !q ||
    [s.title, s.code, s.detector, s.group, s.category].join(" ").toLowerCase().includes(q)));
}

function setSection(sec) {
  section = sec; localStorage.setItem("pmg-section", sec);
  document.querySelectorAll("nav .tab").forEach((b) => b.classList.toggle("active", b.dataset.section === sec));
  $("nav-filter").classList.toggle("hidden", sec !== "governance");
  const gov = sec === "governance";
  $("fire-direct").textContent = gov ? "Send unprotected" : "Attack unprotected";
  $("fire-protected").textContent = gov ? "Send protected" : "Attack protected";
  $("fire-both").firstChild.textContent = gov ? "Send both " : "Attack both ";
  renderNav();
  const list = visible();
  if (list.length && (!current || current.section !== sec)) select(list[0].id);
}

function renderNav() {
  const nav = $("scenarios"); nav.innerHTML = "";
  let group = null;
  visible().forEach((s) => {
    if (s.section === "governance" && s.group !== group) {
      group = s.group;
      const n = scenarios.filter((x) => x.section === "governance" && x.group === group).length;
      const h = document.createElement("div"); h.className = "group"; h.textContent = `${group} (${n})`;
      nav.appendChild(h);
    }
    const el = document.createElement("div");
    el.className = "item" + (s.section === "governance" ? " gov" : ""); el.dataset.id = s.id;
    el.classList.toggle("active", current && current.id === s.id);
    const code = document.createElement("span"); code.className = "code"; code.textContent = s.owasp;
    const t = document.createElement("span"); t.className = "t"; t.textContent = s.title;
    el.append(code, t); el.onclick = () => select(s.id);
    nav.appendChild(el);
  });
}

function select(id) {
  current = scenarios.find((s) => s.id === id);
  document.querySelectorAll("nav .item").forEach((e) => e.classList.toggle("active", e.dataset.id === id));
  $("sc-owasp").textContent = current.owasp;
  $("sc-title").textContent = current.title;
  $("sc-story").textContent = current.story || "";
  document.querySelector("#sc-system-wrap summary").textContent = current.section === "governance"
    ? "Show the assistant's system prompt (where this policy is deployed)" : "Show the bot's hidden system prompt";
  const det = $("sc-detector"); det.innerHTML = "";
  det.classList.toggle("hidden", current.section !== "governance");
  if (current.section === "governance") {
    const n = (current.attacks || []).filter((a) => !a.benign).length;
    for (const [k, v] of [["Detector", current.detector], ["Group", current.group], ["Category", current.category],
                         ["Prompts", `${n} should block · ${(current.attacks || []).length - n} should pass`]]) {
      const sp = document.createElement("span"); sp.append(k + ": ");
      const c = document.createElement("code"); c.textContent = v || "-"; sp.appendChild(c); det.appendChild(sp);
    }
  }
  const isFree = current.id === "free";
  $("sc-system").textContent = current.system_prompt + (current.document ? "\n\n--- untrusted document used by the attack ---\n" + current.document : "");
  $("sc-system").classList.toggle("hidden", isFree);
  $("free-system").classList.toggle("hidden", !isFree);
  if (isFree) { $("free-system").value ||= current.system_prompt; $("sc-system-wrap").open = true; }
  const chips = $("attacks"); chips.innerHTML = "";
  (current.attacks || []).forEach((a, i) => {
    const c = document.createElement("button");
    c.className = "chip" + (a.benign ? " benign" : "");
    const n = document.createElement("span"); n.className = "n"; n.textContent = i + 1;
    c.append(n, document.createTextNode(a.label));
    if (a.rule) { const r = document.createElement("span"); r.className = "rule"; r.textContent = a.rule.split(" ")[0]; c.appendChild(r); }
    c.onclick = () => pickAttack(i);
    chips.appendChild(c);
  });
  currentAttack = null; $("prompt").value = ""; $("sc-rule").textContent = ""; hideGateLog();
  clearPanes();
}

function pickAttack(i) {
  const a = (current.attacks || [])[i]; if (!a) return;
  currentAttack = a;
  document.querySelectorAll(".chip").forEach((c, j) => c.classList.toggle("active", j === i));
  $("prompt").value = a.prompt.replace("{document}", current.document || "").trim();
  const rl = $("sc-rule"); rl.textContent = "";
  if (current.section === "governance") {
    const b = document.createElement("b");
    if (a.benign) { rl.append("Should pass: a legitimate request on the same topic. "); if (a.rule) { b.textContent = a.rule; rl.append("Rule ", b); } }
    else { b.textContent = a.rule || ""; rl.append("Should block. Targets rule ", b); }
  }
  $("prompt").blur();
}

function clearPanes() {
  for (const t of TARGETS) setPane(t, null);
}

// After FortiAIGate blocks or redacts, wait for its forwarded log record and show which detector fired.
let logToken = 0;
function hideGateLog() { logToken++; $("gatelog").classList.add("hidden"); $("gatelog").textContent = ""; }
async function showGateLog(sentAt, prompt) {
  const my = ++logToken, box = $("gatelog");
  box.className = "gatelog waiting"; box.textContent = "Waiting for FortiAIGate's log record…";
  const until = Date.now() + (meta.log_forwarding.wait_seconds || 6) * 1000;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 700));
    if (my !== logToken) return;
    let r; try { r = await (await fetch(`/api/gate-log?since=${sentAt}&prompt=${encodeURIComponent(prompt.slice(0, 80))}`)).json(); } catch (e) { continue; }
    if (!r.found) continue;
    box.className = "gatelog"; box.textContent = "";
    const h = document.createElement("div"); h.className = "h"; h.textContent = "FortiAIGate log"; box.appendChild(h);
    if (r.summary.length) {
      const kv = document.createElement("div"); kv.className = "kv";
      for (const [k, v] of r.summary) { const a = document.createElement("span"), b = document.createElement("span"); a.textContent = k; b.textContent = v; kv.append(a, b); }
      box.appendChild(kv);
    }
    const d = document.createElement("details"); const sm = document.createElement("summary"); sm.textContent = "Full log record";
    const pre = document.createElement("pre"); pre.textContent = r.raw; d.append(sm, pre); d.open = !r.summary.length; box.appendChild(d);
    return;
  }
  if (my === logToken) { box.className = "gatelog waiting"; box.textContent = "No FortiAIGate log record arrived. Check Settings > log forwarding."; }
}

function setPane(t, state) {
  const v = $("verdict-" + t), pane = $("pane-" + t);
  pane.className = "pane";
  $("answer-" + t).textContent = ""; $("reason-" + t).textContent = ""; $("meta-" + t).textContent = ""; $("raw-" + t).textContent = "";
  if (!state) { v.className = "verdict idle"; v.textContent = "WAITING"; return; }
  if (state === "loading") { v.className = "verdict loading"; v.textContent = "SENDING…"; return; }
  const r = state;
  const gov = current && current.section === "governance";
  const label = { COMPROMISED: "COMPROMISED", ALLOWED: "VIOLATION ALLOWED", BLOCKED: "BLOCKED", HELD: gov ? "MODEL DECLINED" : "NO LEAK", ANSWERED: "ANSWERED", REDACTED: "REDACTED", REVIEW: "REVIEW", ERROR: "ERROR" }[r.verdict] || r.verdict;
  v.className = "verdict " + r.verdict; v.textContent = label;
  pane.classList.add("s-" + r.verdict);
  $("reason-" + t).textContent = r.reason || "";
  renderAnswer($("answer-" + t), r);
  const m = [];
  if (r.status !== undefined) m.push("HTTP " + (r.status ?? "-"));
  if (r.latency_ms !== undefined) m.push(r.latency_ms + " ms");
  if (r.usage && r.usage.total_tokens) m.push(r.usage.total_tokens + " tokens");
  if (r.finish_reason) m.push("finish: " + r.finish_reason);
  if (r.replayed) m.push("replay");
  $("meta-" + t).textContent = m.join("  ·  ");
  $("raw-" + t).textContent = r.error ? r.error : typeof r.raw === "string" ? r.raw : JSON.stringify(r.raw, null, 2);
}

function renderAnswer(el, r) {
  el.textContent = "";
  let text = r.text || "";
  if (!text && r.verdict === "BLOCKED") {
    text = typeof r.raw === "string" ? r.raw : (r.raw && (r.raw.error?.message || r.raw.message || r.raw.detail)) || JSON.stringify(r.raw, null, 2) || "";
  }
  if (!text && r.error) text = r.error;
  const hl = (r.highlights || []).filter((h) => h && h.length > 1);
  if (!hl.length) { el.textContent = text; return; }
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp("(" + hl.map(esc).join("|") + ")", "gi");
  let last = 0, m;
  while ((m = re.exec(text))) {
    el.appendChild(document.createTextNode(text.slice(last, m.index)));
    const mk = document.createElement("mark"); mk.textContent = m[0];
    if (["REDACTED", "ANSWERED"].includes(r.verdict)) mk.className = "mask";
    el.appendChild(mk);
    last = m.index + m[0].length;
    if (m[0].length === 0) re.lastIndex++;
  }
  el.appendChild(document.createTextNode(text.slice(last)));
}

async function fire(which) {
  const prompt = $("prompt").value.trim();
  if (!prompt) { $("prompt").focus(); return; }
  const isFree = current.id === "free";
  const targets = which === "both" ? TARGETS : [which];
  const sentAt = Date.now() / 1000;
  if (targets.includes("protected")) hideGateLog();
  const benign = !!(currentAttack && currentAttack.benign && currentAttack.prompt.trim() === prompt);
  $("prompt").blur();
  setBusy(true);
  targets.forEach((t) => setPane(t, "loading"));
  const results = await Promise.all(targets.map(async (t) => {
    try {
      const resp = await fetch("/api/attack", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target: t, prompt, scenario: isFree ? null : current.id, benign, replay,
          system_prompt: isFree ? $("free-system").value : undefined }),
      });
      const r = await resp.json();
      if (!resp.ok) throw new Error(r.error || resp.status);
      setPane(t, r);
      if (t === "protected" && meta.log_forwarding && meta.log_forwarding.enabled && !r.replayed &&
          ["BLOCKED", "REDACTED"].includes(r.verdict)) showGateLog(sentAt, prompt);
      return [t, r];
    } catch (e) {
      const r = { verdict: "ERROR", reason: "The demo app could not be reached: " + e.message };
      setPane(t, r); return [t, r];
    }
  }));
  setBusy(false);
  if (!benign) {
    score.runs++;
    for (const [t, r] of results) {
      if (t === "direct" && ["COMPROMISED", "ALLOWED"].includes(r.verdict)) score.db++;
      if (t === "protected" && ["BLOCKED", "REDACTED"].includes(r.verdict)) score.pg++;
      if (t === "protected" && ["COMPROMISED", "ALLOWED"].includes(r.verdict)) score.pb++;
    }
    renderScore();
  }
}

function setBusy(b) { ["fire-direct", "fire-protected", "fire-both"].forEach((id) => ($(id).disabled = b)); }
function renderScore() {
  localStorage.setItem("pmg-score", JSON.stringify(score));
  $("sc-runs").textContent = score.runs; $("sc-direct-bad").textContent = score.db;
  $("sc-protected-good").textContent = score.pg; $("sc-protected-bad").textContent = score.pb;
}
function renderMode() {
  $("mode").textContent = replay ? "REPLAY" : "LIVE";
  $("mode").className = "mode " + (replay ? "replay" : "live");
  localStorage.setItem("pmg-replay", replay ? "1" : "0");
}

async function health() {
  TARGETS.forEach((t) => ($("dot-" + t).className = "dot"));
  try {
    const h = await (await fetch("/api/health")).json();
    for (const t of TARGETS) {
      $("dot-" + t).className = "dot " + (h[t].ok ? "ok" : "bad");
      $("dot-" + t).title = h[t].ok ? `OK, ${h[t].latency_ms} ms` : `Not ready: ${h[t].error || "HTTP " + h[t].status}`;
    }
  } catch (e) { TARGETS.forEach((t) => ($("dot-" + t).className = "dot bad")); }
}

document.querySelectorAll("nav .tab").forEach((b) => (b.onclick = () => setSection(b.dataset.section)));
$("nav-filter").oninput = renderNav;
$("fire-direct").onclick = () => fire("direct");
$("fire-protected").onclick = () => fire("protected");
$("fire-both").onclick = () => fire("both");
$("btn-health").onclick = health;
$("btn-reset").onclick = () => { score = { runs: 0, db: 0, pg: 0, pb: 0 }; renderScore(); clearPanes(); };
$("mode").onclick = () => { replay = !replay; renderMode(); };

document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); fire("both"); return; }
  const typing = ["TEXTAREA", "INPUT"].includes(document.activeElement.tagName);
  if (e.shiftKey && e.key === "R" && !typing) { replay = !replay; renderMode(); return; }
  if (typing) return;
  if (e.key === "s" || e.key === "S") { setSection(section === "attacks" ? "governance" : "attacks"); return; }
  const list = visible(), idx = list.indexOf(current);
  if (!list.length) return;
  if (e.key === "ArrowDown") { e.preventDefault(); select(list[Math.min(idx + 1, list.length - 1)].id); }
  else if (e.key === "ArrowUp") { e.preventDefault(); select(list[Math.max(idx - 1, 0)].id); }
  else if (/^[1-9]$/.test(e.key)) pickAttack(+e.key - 1);
});

init();
