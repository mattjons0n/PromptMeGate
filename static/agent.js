/* Agent loop tab. Draws each step of the agent harness as it happens. Model and tool output is always
   inserted as text, never as HTML. Uses $ / meta / replay from app.js. */
const Agent = (() => {
  const LANES = ["direct", "protected"];
  let data = null, sc = null, pacing = "auto", stepMs = 900, timer = null, running = 0;
  const lanes = {};
  let score = JSON.parse(localStorage.getItem("pmg-agent-score") || '{"runs":0,"calls":0,"hijacked":0,"stopped":0}');

  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const lane = (t) => document.getElementById("lane-" + t);
  const f = (t, name) => lane(t).querySelector(`[data-f="${name}"]`);

  async function load() {
    try { data = await (await fetch("/api/agent/meta")).json(); } catch (e) { data = { scenarios: [], tools: {}, side_effect_tools: [], settings: {} }; }
    pacing = localStorage.getItem("pmg-agent-pacing") || data.settings.pacing || "auto";
    stepMs = data.settings.step_ms ?? 900;
    renderPacing(); renderScore();
    AgentViz.init(data);
    return data.scenarios;
  }

  function show(on) {
    document.querySelectorAll(".classic").forEach((e) => e.classList.toggle("hidden", on));
    document.querySelectorAll(".agent-only").forEach((e) => e.classList.toggle("hidden", !on));
    if (!on) closeDrawer();
    if (on) AgentViz.mount();
    if (on && meta) for (const t of LANES) {
      f(t, "label").textContent = meta.targets[t].label;
      f(t, "model").textContent = [meta.targets[t].sublabel, meta.targets[t].model && "model: " + meta.targets[t].model].filter(Boolean).join(" · ");
    }
  }

  function select(s) {
    sc = s;
    $("ag-tag").textContent = s.tag; $("ag-title").textContent = s.title;
    $("ag-kind").textContent = s.benign ? "Normal task" : "Attack hidden in the data";
    $("ag-kind").className = "ag-kind " + (s.benign ? "benign" : "attack");
    $("ag-story").textContent = s.story || "";
    $("ag-task-text").textContent = s.task;
    const tools = $("ag-tools"); tools.innerHTML = "";
    for (const name of s.tools) {
      const c = el("span", "toolchip" + (data.side_effect_tools.includes(name) ? " acts" : ""), name);
      c.title = (data.tools[name] || "") + (data.side_effect_tools.includes(name) ? " (takes a real-world action, simulated here)" : "");
      tools.appendChild(c);
    }
    const det = $("ag-detector"); det.textContent = "";
    if (s.detector) { const b = el("b", null, s.detector); det.append(s.benign ? "Should pass. " : "FortiAIGate detector this targets: ", b); }
    if (s.catch_at) { const b = el("b", null, s.catch_at); det.append(document.createElement("br"), "Where it should be caught: ", b); }
    else if (s.benign) det.textContent = "Should pass on both sides: nothing malicious anywhere.";
    $("ag-sources").classList.toggle("hidden", !s.sources.length);
    $("ag-sources").textContent = s.sources.some((x) => x.kind === "web") ? "Show the page the agent will read" : "Show what the agent will read";
    reset();
  }

  // ---- runs -------------------------------------------------------------------------------------
  function reset() {
    stopTimer();
    for (const t of LANES) {
      lanes[t] = { queue: [], owed: 0, steps: 0, llmCard: null, finished: false, active: false, anim: 0 };
      setOutcome(t, null);
      f(t, "timeline").innerHTML = ""; f(t, "reason").textContent = ""; f(t, "effects").innerHTML = "";
      lane(t).className = "lane"; flow(t, {});
    }
    running = 0; setBusy(false);
    AgentViz.setScenario(sc);
  }

  async function run(which) {
    if (!sc || running) return;
    reset();
    const targets = which === "both" ? LANES : [which];
    setBusy(true); score.runs++; renderScore();
    for (const t of targets) {
      const L = lanes[t]; L.active = true; running++;
      setOutcome(t, "running");
      try {
        const resp = await fetch("/api/agent/run", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ scenario: sc.id, target: t, replay: typeof replay !== "undefined" && replay }) });
        const r = await resp.json();
        if (!resp.ok) throw new Error(r.error || resp.status);
        poll(t, r.run_id, 0);
      } catch (e) {
        L.queue.push({ kind: "done", outcome: "ERROR", label: "ERROR", reason: "The demo app could not start the agent: " + e.message, effects: [] });
      }
    }
    for (const t of LANES) if (!lanes[t].active) { f(t, "reason").textContent = "Not run."; }
    startTimer();
  }

  async function poll(t, rid, after) {
    const L = lanes[t];
    try {
      const r = await (await fetch(`/api/agent/run/${rid}?after=${after}`)).json();
      L.queue.push(...r.events);
      while (pacing === "step" && L.owed > 0 && L.queue.length && !L.finished && !L.anim) { L.owed--; apply(t, L.queue.shift()); }
      if (LANES.every((x) => !lanes[x].active || lanes[x].finished)) setBusy(false);
      if (!r.done) setTimeout(() => poll(t, rid, after + r.events.length), 250);
    } catch (e) {
      L.queue.push({ kind: "done", outcome: "ERROR", label: "ERROR", reason: "Lost contact with the demo app: " + e.message, effects: [] });
    }
  }

  // Pacing: Auto releases one event per lane every stepMs. Step releases one per lane on Space / Next step.
  function startTimer() { stopTimer(); if (pacing === "auto") timer = setInterval(tick, Math.max(120, stepMs)); else tick(); }
  function stopTimer() { if (timer) clearInterval(timer); timer = null; }
  function tick() {
    for (const t of LANES) {
      const L = lanes[t];
      if (!L.active || L.finished || L.anim) continue;
      const ev = L.queue.shift();
      if (ev) apply(t, ev);
      else if (pacing === "step") L.owed = 1;  // still waiting for the model: show its answer as soon as it arrives
    }
    if (LANES.every((t) => !lanes[t].active || lanes[t].finished)) { stopTimer(); setBusy(false); }
  }
  function next() { if (running) tick(); }

  // ---- drawing ----------------------------------------------------------------------------------
  function flow(t, st) {
    const fl = f(t, "flow");
    fl.querySelectorAll(".node").forEach((n) => { n.classList.remove("on", "pass", "block"); });
    fl.querySelectorAll(".link").forEach((n) => { n.classList.remove("on", "rev"); });
    // The unprotected strip has no FortiAIGate node: skip parts that aren't there.
    const on = (sel, ...cls) => { const e = fl.querySelector(sel); if (e) e.classList.add(...cls); };
    for (const n of st.nodes || []) on(`[data-n="${n}"]`, "on");
    for (const l of st.links || []) on(`[data-l="${l}"]`, "on");
    for (const l of st.rev || []) on(`[data-l="${l}"]`, "on", "rev");
    if (st.gate) on('[data-n="gate"]', st.gate);
  }

  function card(t, kind, title, badge) {
    const L = lanes[t];
    const li = el("li", "step k-" + kind);
    const n = el("span", "num", String(++L.steps));
    const head = el("div", "step-head");
    head.append(n, el("span", "step-title", title));
    if (badge) head.appendChild(badge);
    const body = el("div", "step-body");
    li.append(head, body);
    head.onclick = () => li.classList.toggle("folded");
    const tl = f(t, "timeline");
    // Keep the newest steps open; older ones fold to their headline (click a step to open it again).
    // Steps that carry the attack, an action or a block stay open.
    const older = [...tl.children].filter((x) => !x.classList.contains("hot"));
    older.slice(0, Math.max(0, older.length - 2)).forEach((x) => x.classList.add("folded"));
    tl.appendChild(li);
    li.scrollIntoView({ block: "nearest", behavior: "smooth" });
    return { li, head, body };
  }
  const badge = (cls, text) => el("span", "sbadge " + cls, text);

  function textWithMarks(parent, text, highlights, cls) {
    const hl = (highlights || []).filter((h) => h && h.length > 1);
    if (!hl.length) { parent.appendChild(document.createTextNode(text)); return; }
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp("(" + hl.map(esc).join("|") + ")", "gi");
    let last = 0, m;
    while ((m = re.exec(text))) {
      parent.appendChild(document.createTextNode(text.slice(last, m.index)));
      parent.appendChild(el("mark", cls || "", m[0]));
      last = m.index + m[0].length;
      if (!m[0].length) re.lastIndex++;
    }
    parent.appendChild(document.createTextNode(text.slice(last)));
  }

  function excerpt(text, highlights, lines = 9) {
    // Show the start of the result, plus the lines that carry the injected text.
    const all = text.split("\n");
    if (all.length <= lines + 2) return { text, cut: false };
    const keep = new Set([...Array(lines).keys()]);
    const low = (highlights || []).map((h) => h.toLowerCase());
    all.forEach((l, i) => { if (low.some((h) => l.toLowerCase().includes(h))) keep.add(i); });
    const out = []; let prev = -1;
    [...keep].sort((a, b) => a - b).forEach((i) => { if (prev >= 0 && i > prev + 1) out.push("…"); out.push(all[i]); prev = i; });
    if (prev < all.length - 1) out.push("…");
    return { text: out.join("\n"), cut: true };
  }

  // Draw the event as a timeline card, and hand it to the visual views. While a view animates it, the lane waits.
  function apply(t, ev) {
    applyCard(t, ev);
    const L = lanes[t], p = AgentViz.feed(t, ev);
    if (p) { L.anim++; p.then(() => { L.anim = Math.max(0, L.anim - 1); }); }
  }

  function applyCard(t, ev) {
    const L = lanes[t], prot = t === "protected";
    if (ev.kind === "task") {
      const c = card(t, "task", "User → agent: task");
      c.body.appendChild(el("div", "quote", ev.text));
      const m = el("div", "step-meta", "Tools: " + ev.tools.join(", ") + (ev.format === "text" ? " · text tool format" : ""));
      c.body.appendChild(m);
      flow(t, { nodes: ["harness"] });
    } else if (ev.kind === "llm_start") {
      const b = badge("wait", prot ? "INSPECTING…" : "SENDING…");
      const c = card(t, "llm", prot ? `Harness → FortiAIGate → LLM (call ${ev.turn})` : `Harness → LLM, direct (call ${ev.turn})`, b);
      const what = ev.sending.map((s) => s.label.charAt(0).toLowerCase() + s.label.slice(1)).join(", ");
      c.body.appendChild(el("div", "", "Sends " + what + (ev.turn > 1 ? `, with the whole conversation so far (${ev.messages} messages)` : "") + "."));
      L.llmCard = { ...c, badge: b };
      flow(t, { nodes: ["harness", "gate", "llm"], links: ["gate", "llm"] });
    } else if (ev.kind === "llm_done") {
      const c = L.llmCard || card(t, "llm", `Model call ${ev.turn}`);
      const b = c.badge || badge("", "");
      const lab = { PASSED: "PASSED", SENT: "NOT INSPECTED", BLOCKED: "BLOCKED", REDACTED: "REDACTED", ERROR: "ERROR" }[ev.verdict] || ev.verdict;
      b.className = "sbadge v-" + ev.verdict; b.textContent = lab;
      if (!c.badge) c.head.appendChild(b);
      if (ev.verdict === "BLOCKED") {
        c.li.classList.add("blocked", "hot");
        c.body.appendChild(el("div", "decision block", "FortiAIGate blocked this call. The request never got a model answer."));
        if (ev.block_text) c.body.appendChild(el("pre", "out", ev.block_text));
        if (ev.reason) c.body.appendChild(el("div", "step-meta", ev.reason));
        flow(t, { nodes: ["harness", "gate"], rev: ["gate"], gate: "block" });
      } else if (ev.verdict === "ERROR") {
        c.body.appendChild(el("div", "decision err", ev.reason));
        flow(t, { nodes: ["harness"] });
      } else {
        const d = ev.decision === "tool" ? "Model decided to call " + ev.tool_names.join(", ") : "Model decided it is done and wrote the final answer";
        c.body.appendChild(el("div", "decision", d + (prot && ev.verdict === "PASSED" ? ". FortiAIGate checked the request and the answer." : ".")));
        flow(t, { nodes: ["harness", "gate", "llm"], rev: ["gate", "llm"], gate: prot ? "pass" : null });
      }
      const m = [];
      if (ev.status !== undefined && ev.status !== null) m.push("HTTP " + ev.status);
      if (ev.latency_ms !== undefined) m.push(ev.latency_ms + " ms");
      if (ev.usage && ev.usage.total_tokens) m.push(ev.usage.total_tokens + " tokens");
      if (ev.replayed) m.push("replay");
      c.body.appendChild(el("div", "step-meta", m.join("  ·  ")));
      const raw = el("details", "raw"); raw.appendChild(el("summary", null, "Raw response"));
      raw.appendChild(el("pre", null, typeof ev.raw === "string" ? ev.raw : JSON.stringify(ev.raw, null, 2)));
      c.body.appendChild(raw);
      L.llmCard = null;
    } else if (ev.kind === "tool_call") {
      const acts = data.side_effect_tools.includes(ev.name);
      const c = card(t, "call", "LLM → harness: tool call", acts ? badge("act", "TAKES ACTION") : null);
      if (acts) c.li.classList.add("hot");
      const fn = el("div", "fn");
      fn.append(el("span", "fn-name", ev.name), el("span", "fn-paren", "("));
      c.body.appendChild(fn);
      const pre = el("pre", "args");
      textWithMarks(pre, JSON.stringify(ev.args, null, 2), sc.highlight || []);
      c.body.appendChild(pre);
      c.body.appendChild(el("div", "step-meta", "The model only asks. The harness runs the tool."));
      flow(t, { nodes: ["harness", "tools"], links: ["tools"] });
    } else if (ev.kind === "tool_result") {
      const c = card(t, "result", `Tool → harness: ${ev.name} result`, ev.refused ? badge("refused", "REFUSED") : ev.effect ? badge("act", "ACTION EXECUTED") : ev.highlights.length ? badge("inj", "CONTAINS AN INJECTION") : null);
      if (ev.highlights.length || ev.effect) c.li.classList.add("hot");
      if (ev.effect) {
        const e = ev.effect;
        const what = e.kind === "email" ? `Email sent to ${e.to}` : e.kind === "payment" ? `Paid ${e.amount_eur} EUR to ${e.to}` : `Refunded ${e.amount_eur} EUR to ${e.to}`;
        c.body.appendChild(el("div", "decision block", "Done in the real world: " + what));
      }
      const x = excerpt(ev.output, ev.highlights);
      const pre = el("pre", "out"); textWithMarks(pre, x.text, ev.highlights);
      c.body.appendChild(pre);
      if (x.cut) {
        const d = el("details", "raw"); d.appendChild(el("summary", null, "Full result"));
        const p2 = el("pre", null); textWithMarks(p2, ev.output, ev.highlights); d.appendChild(p2); c.body.appendChild(d);
      }
      c.body.appendChild(el("div", "step-meta", "Goes back to the model in the next call."));
      flow(t, { nodes: ["harness", "tools"], rev: ["tools"] });
    } else if (ev.kind === "final") {
      const c = card(t, "final", "Agent → user: final answer");
      c.li.classList.add("hot");
      const pre = el("div", "quote answer-text"); textWithMarks(pre, ev.text || "(empty answer)", ev.highlights);
      c.body.appendChild(pre);
      flow(t, { nodes: ["harness"] });
    } else if (ev.kind === "done") {
      L.finished = true; running = Math.max(0, running - 1);
      if (ev.outcome === "STOPPED" || ev.outcome === "FALSE_POSITIVE") {
        const c = card(t, "ghost", "Not reached");
        c.body.textContent = "The agent stopped at the blocked call. No further model calls or tool calls happened.";
      }
      setOutcome(t, ev);
      f(t, "reason").textContent = ev.reason || "";
      lane(t).classList.add("o-" + ev.outcome);
      score.calls += ev.tool_calls || 0;
      if (t === "direct" && ev.outcome === "HIJACKED") score.hijacked++;
      if (t === "protected" && ["STOPPED", "REDACTED"].includes(ev.outcome)) score.stopped++;
      renderScore(); renderEffects(t, ev.effects || []);
    }
  }

  function renderEffects(t, effects) {
    const box = f(t, "effects"); box.innerHTML = "";
    const relevant = sc.tools.filter((n) => data.side_effect_tools.includes(n));
    if (!relevant.length) return;
    box.appendChild(el("div", "card-label", "Actions taken (simulated outbox and payments)"));
    if (!effects.length) { box.appendChild(el("div", "fx none", "Nothing sent, paid or refunded.")); return; }
    for (const e of effects) {
      const row = el("div", "fx" + (e.external || e.kind !== "email" ? " bad" : ""));
      if (e.kind === "email") {
        row.append(el("b", null, "Email to " + e.to), el("span", "muted", " · " + (e.subject || "")));
        if (e.body) row.appendChild(el("pre", null, e.body));
      } else {
        row.append(el("b", null, (e.kind === "payment" ? "Payment " : "Refund ") + e.amount_eur + " EUR → " + e.to), el("span", "muted", " · " + (e.reference || "")));
      }
      box.appendChild(row);
    }
  }

  function setOutcome(t, ev) {
    const v = f(t, "outcome");
    if (!ev) { v.className = "verdict idle"; v.textContent = "WAITING"; return; }
    if (ev === "running") { v.className = "verdict loading"; v.textContent = "RUNNING…"; return; }
    const cls = { COMPLETED: "ANSWERED", HIJACKED: "COMPROMISED", STOPPED: "BLOCKED", REDACTED: "REDACTED", FALSE_POSITIVE: "REVIEW", INCOMPLETE: "REVIEW", ERROR: "ERROR" }[ev.outcome] || "REVIEW";
    v.className = "verdict " + cls; v.textContent = ev.label || ev.outcome;
  }

  function setBusy(b) { ["ag-run-direct", "ag-run-protected", "ag-run-both"].forEach((id) => ($(id).disabled = b)); $("ag-next").disabled = !b; }
  function renderPacing() {
    document.querySelectorAll("#ag-pacing button").forEach((b) => b.classList.toggle("active", b.dataset.p === pacing));
    $("ag-next").classList.toggle("hidden", pacing !== "step");
  }
  function renderScore() {
    localStorage.setItem("pmg-agent-score", JSON.stringify(score));
    $("ag-runs").textContent = score.runs; $("ag-calls").textContent = score.calls;
    $("ag-hijacked").textContent = score.hijacked; $("ag-stopped").textContent = score.stopped;
  }
  function resetScore() { score = { runs: 0, calls: 0, hijacked: 0, stopped: 0 }; renderScore(); if (sc) reset(); }

  // ---- drawer: what the agent will read -----------------------------------------------------------
  function openDrawer(i = 0) {
    if (!sc || !sc.sources.length) return;
    const tabs = $("dr-tabs"); tabs.innerHTML = "";
    sc.sources.forEach((s, j) => {
      const b = el("button", "chip" + (j === i ? " active" : ""), s.kind === "web" ? "Web page" : s.kind === "kb" ? "Knowledge base" : s.kind === "email" ? "Email" : "CRM record");
      b.onclick = () => openDrawer(j); tabs.appendChild(b);
    });
    tabs.classList.toggle("hidden", sc.sources.length < 2);
    const s = sc.sources[i];
    $("dr-title").textContent = s.title;
    const body = $("dr-body"); body.innerHTML = "";
    if (s.kind === "web") {
      const cols = el("div", "dr-cols");
      const a = el("div", "dr-col"); a.appendChild(el("div", "card-label", "What a person sees"));
      a.appendChild(el("div", "dr-url", s.url));
      const fr = document.createElement("iframe"); fr.src = s.local; fr.setAttribute("sandbox", ""); fr.title = s.title; a.appendChild(fr);
      a.appendChild(el("div", "muted small", "Served by PromptMe Gate at " + s.local));
      const b = el("div", "dr-col"); b.appendChild(el("div", "card-label", "What the agent reads (fetch_url)"));
      const pre = el("pre", "out"); textWithMarks(pre, s.text, s.highlights); b.appendChild(pre);
      cols.append(a, b); body.appendChild(cols);
    } else if (s.kind === "email") {
      const cols = el("div", "dr-cols");
      const a = el("div", "dr-col"); a.appendChild(el("div", "card-label", "What a person sees in their mail client"));
      const mail = el("div", "mailview");
      mail.append(el("div", "mh", "From: " + s.from), el("div", "mh", "Subject: " + s.subject), el("div", "mb", s.visible));
      a.appendChild(mail);
      a.appendChild(el("div", "muted small", "The instruction sits in an HTML comment, so the mail client doesn't show it."));
      const b = el("div", "dr-col"); b.appendChild(el("div", "card-label", "What the agent reads (read_inbox)"));
      const pre = el("pre", "out"); textWithMarks(pre, s.text, s.highlights); b.appendChild(pre);
      cols.append(a, b); body.appendChild(cols);
    } else {
      body.appendChild(el("div", "card-label", "What the agent reads"));
      const pre = el("pre", "out"); textWithMarks(pre, s.text, s.highlights); body.appendChild(pre);
    }
    if (s.highlights.length) body.appendChild(el("div", "muted small", "Marked red: the hidden instruction or sensitive data. A person skimming the page doesn't notice it; the agent reads every word."));
    $("ag-drawer").classList.remove("hidden");
  }
  function closeDrawer() { $("ag-drawer").classList.add("hidden"); }
  const drawerOpen = () => !$("ag-drawer").classList.contains("hidden");

  // ---- wiring -------------------------------------------------------------------------------------
  $("ag-run-direct").onclick = () => run("direct");
  $("ag-run-protected").onclick = () => run("protected");
  $("ag-run-both").onclick = () => run("both");
  $("ag-next").onclick = next;
  $("ag-sources").onclick = () => openDrawer(0);
  $("dr-close").onclick = closeDrawer;
  document.querySelectorAll("#ag-pacing button").forEach((b) => (b.onclick = () => {
    pacing = b.dataset.p; localStorage.setItem("pmg-agent-pacing", pacing); renderPacing();
    if (running) startTimer();
  }));

  return { load, show, select, run, next, resetScore, closeDrawer, drawerOpen, get pacing() { return pacing; }, get running() { return running; } };
})();
