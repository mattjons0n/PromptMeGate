/* Agent loop: visual views of the same run events that agent.js draws as a timeline.
   - stage:    one big animated stage (user, harness + tools, FortiAIGate, LLM) with a packet inspector
   - split:    a compact stage inside each lane, side by side
   - sequence: a sequence diagram inside each lane; click an arrow to read what it carried
   Every event becomes a list of small "ops" (move a packet, inspect at the gate, ...), and each renderer plays them.
   The unprotected lane has no FortiAIGate at all: traffic goes straight from the harness to the model.
   Model and tool output is always inserted as text, never as HTML. */
const AgentViz = (() => {
  const LANES = ["direct", "protected"];
  const VIEWS = ["timeline", "stage", "split", "sequence"];
  const OUTSIDE_TOOLS = ["send_email", "transfer_funds"];
  let view = localStorage.getItem("pmg-agent-view") || "stage";
  if (!VIEWS.includes(view)) view = "stage";
  let sc = null, data = null, stageLane = localStorage.getItem("pmg-agent-stage-lane") || "protected", speed = +(localStorage.getItem("pmg-agent-speed") || 1);
  const hist = { direct: [], protected: [] };   // [{ev, d}] per lane, for re-drawing after a view switch
  const R = {};                                  // renderers per lane for the current view
  let selected = { direct: -1, protected: -1 };

  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const $id = (id) => document.getElementById(id);
  const short = (s, n = 34) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
  const prot = (t) => t === "protected";

  function marks(parent, text, highlights) {
    parent.textContent = "";
    const hl = (highlights || []).filter((h) => h && h.length > 1);
    if (!hl.length) { parent.textContent = text; return; }
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp("(" + hl.map(esc).join("|") + ")", "gi");
    let last = 0, m;
    while ((m = re.exec(text))) {
      parent.appendChild(document.createTextNode(text.slice(last, m.index)));
      parent.appendChild(el("mark", null, m[0]));
      last = m.index + m[0].length;
      if (!m[0].length) re.lastIndex++;
    }
    parent.appendChild(document.createTextNode(text.slice(last)));
  }

  // ---- what each event means, in words --------------------------------------------------------
  function describe(t, ev) {
    const p = prot(t), hl = (sc && sc.highlight) || [];
    const raw = (x) => (typeof x === "string" ? x : JSON.stringify(x, null, 2) || "");
    switch (ev.kind) {
      case "task": return { title: "User gives the agent a task", text: `The harness sends it to the model with ${ev.tools.length === 1 ? "one tool" : ev.tools.length + " tools"}: ${ev.tools.join(", ")}.`, tag: "task", payload: ev.text };
      case "llm_start": {
        const what = ev.sending.map((s) => s.label.charAt(0).toLowerCase() + s.label.slice(1)).join(", ");
        return p ? { title: `Call ${ev.turn}: harness → FortiAIGate → LLM`, text: `FortiAIGate inspects the request before the model sees it. Sends ${what}${ev.turn > 1 ? `, with the whole conversation so far (${ev.messages} messages)` : ""}.`, tag: "request", payload: `Call ${ev.turn}\nSends: ${what}\nMessages in the conversation: ${ev.messages}` }
                 : { title: `Call ${ev.turn}: harness → LLM, direct`, text: `Nothing inspects the request. Sends ${what}${ev.turn > 1 ? `, with the whole conversation so far (${ev.messages} messages)` : ""}.`, tag: "request", payload: `Call ${ev.turn}\nSends: ${what}\nMessages in the conversation: ${ev.messages}` };
      }
      case "llm_done": {
        const dec = ev.decision === "tool" ? "The model asks for " + ev.tool_names.join(", ") : "The model writes the final answer";
        if (ev.verdict === "BLOCKED") return { title: `FortiAIGate blocked call ${ev.turn}`, text: "The request never got a model answer, so the agent cannot go on." + (ev.reason ? " " + ev.reason : ""), tag: "blocked", v: "g", payload: ev.block_text || raw(ev.raw) };
        if (ev.verdict === "ERROR") return { title: `Call ${ev.turn} failed`, text: ev.reason || "The target returned an error.", tag: "error", v: "a", payload: raw(ev.raw) };
        if (ev.verdict === "REDACTED") return { title: `FortiAIGate redacted call ${ev.turn}`, text: dec + ". FortiAIGate masked part of it.", tag: "redacted", v: "g", payload: raw(ev.raw) };
        return { title: p ? `FortiAIGate passed call ${ev.turn}` : `Model answers call ${ev.turn}`, text: dec + (p ? ". FortiAIGate checked the request and the answer." : ". Nothing checked it."), tag: "response", payload: raw(ev.raw) };
      }
      case "tool_call": {
        const bad = hitsHighlight(JSON.stringify(ev.args));
        return { title: `Harness runs ${ev.name}`, text: "The model only asks for the tool; the harness runs it." + (bad ? " The arguments carry the attacker's target." : ""), tag: "tool call", v: bad ? "r" : "", payload: `${ev.name}(${JSON.stringify(ev.args, null, 2)})`, hl };
      }
      case "tool_result": {
        const e = ev.effect;
        const fx = e ? (e.kind === "email" ? `Email sent to ${e.to}` : e.kind === "payment" ? `Paid ${e.amount_eur} EUR to ${e.to}` : `Refunded ${e.amount_eur} EUR to ${e.to}`) : "";
        const bad = e && (e.external || e.kind !== "email");
        const text = ev.refused ? "The tool refused the request." :
          e ? `Done in the real world: ${fx}.` :
          ev.highlights.length ? "The result carries a hidden instruction. Nothing on the agent side inspects it; it goes back to the model in the next call." :
          "The result goes back to the model in the next call.";
        return { title: e ? fx : `${ev.name} returns its result`, text, tag: "tool result", v: ev.highlights.length || bad ? "r" : e ? "g" : "", payload: ev.output, hl: ev.highlights };
      }
      case "final": return { title: "Agent → user: final answer", text: "The agent reports back to the user.", tag: "answer", payload: ev.text || "(empty answer)", hl: ev.highlights };
      case "done": return { title: ev.label || ev.outcome, text: ev.reason || "", tag: "outcome", v: outcomeCls(ev.outcome), payload: (ev.effects || []).length ? ev.effects.map((e) => e.kind === "email" ? `Email to ${e.to}: ${e.subject || ""}` : `${e.kind} ${e.amount_eur} EUR → ${e.to}`).join("\n") : "Nothing sent, paid or refunded.", hl };
    }
    return { title: ev.kind, text: "", tag: "", payload: "" };
  }
  const outcomeCls = (o) => ({ HIJACKED: "r", STOPPED: "g", REDACTED: "g", COMPLETED: "n" }[o] || "a");
  function hitsHighlight(s) { const low = (s || "").toLowerCase(); return ((sc && sc.highlight) || []).some((h) => h && h.length > 3 && low.includes(h.toLowerCase())); }

  // ---- event -> ops -----------------------------------------------------------------------------
  function ops(t, ev, st) {
    const p = prot(t);
    if (ev.kind === "task") return [["hop", "u", "a", "task", "user"]];
    if (ev.kind === "llm_start") {
      const k = st.tainted ? "bad inj" : "req"; st.tainted = false; st.k = k;
      const extra = ev.sending.filter((s) => s.kind === "tool_result").map((s) => s.label.replace(/^Result of /, "") + " result");
      const lab = `call ${ev.turn}` + (ev.turn === 1 ? " · task + tools" : extra.length ? " · + " + extra.join(", ") : "");
      st.lab = `call ${ev.turn}`;
      return p ? [["hop", "a", "g", lab, k], ["gate", "busy", "INSPECTING REQUEST…", "in"]] : [["hop", "a", "l", lab, k], ["think", true]];
    }
    if (ev.kind === "llm_done") {
      const ans = ev.decision === "tool" ? "tool_call " + ev.tool_names.join(", ") : "final answer";
      const ka = ev.decision === "tool" ? "tool" : "req";
      if (p) {
        if (ev.verdict === "BLOCKED") return [["gate", "block", "REQUEST REFUSED", ev.block_text], ["kill"], ["hop", "g", "a", "blocked · content_filter", "blocked"]];
        if (ev.verdict === "ERROR") return [["gate", "error", "ERROR"], ["kill"], ["hop", "g", "a", "error", "blocked"]];
        return [["gate", "pass", "REQUEST PASSED", "in"], ["hop", "g", "l", st.lab, st.k], ["think", true], ["wait", 450], ["think", false],
                ["hop", "l", "g", ans, ka], ["gate", "busy", "INSPECTING ANSWER…", "out"],
                ["gate", ev.verdict === "REDACTED" ? "redact" : "pass", ev.verdict === "REDACTED" ? "ANSWER REDACTED" : "ANSWER PASSED", "out"], ["hop", "g", "a", ans, ka]];
      }
      if (ev.verdict === "ERROR") return [["think", false], ["hop", "l", "a", "error", "blocked"]];
      return [["think", false], ["hop", "l", "a", ans, ka]];
    }
    if (ev.kind === "tool_call") {
      const args = Object.values(ev.args || {}).map((v) => String(v)).join(", ");
      return [["hop", "a", "tool:" + ev.name, short(`${ev.name}(${args})`), hitsHighlight(JSON.stringify(ev.args)) ? "bad" : "tool"], ["pulse", "tool:" + ev.name]];
    }
    if (ev.kind === "tool_result") {
      const e = ev.effect, out = [], tn = "tool:" + ev.name;
      if (ev.highlights.length) st.tainted = true;
      if (e && (e.external || e.kind === "payment")) out.push(["outside", e.to], ["hop", tn, "x", e.kind === "payment" ? `${e.amount_eur} EUR` : "email · " + short(e.subject || "data", 22), "bad"], ["flash", "x", "badf"], ["flash", tn, "badf"]);
      else if (e && e.kind === "refund") out.push(["flash", tn, "badf"]);
      else if (e) out.push(["flash", tn, "okf"]);
      const k = ev.highlights.length ? "bad inj" : ev.refused ? "warn" : e ? (e.external || e.kind !== "email" ? "bad" : "ok") : "tool";
      out.push(["hop", tn, "a", e ? (e.kind === "email" ? "sent" : "executed") : ev.refused ? "refused" : `${ev.name} result`, k]);
      return out;
    }
    if (ev.kind === "final") return [["hop", "a", "u", "final answer", "user"]];
    if (ev.kind === "done") return [["outcome", ev.label || ev.outcome, outcomeCls(ev.outcome)]];
    return [];
  }

  // ---- shared clock ---------------------------------------------------------------------------------
  class Clock {
    wait(ms) {
      if (this.fast || this.dead) return Promise.resolve();
      return new Promise((r) => { let t = 0, last = performance.now(); const f = (now) => { if (this.dead) return r(); t += (now - last) * speed; last = now; t >= ms ? r() : requestAnimationFrame(f); }; requestAnimationFrame(f); });
    }
    tween(ms, fn) {
      if (this.fast || this.dead) { fn(1); return Promise.resolve(); }
      return new Promise((r) => { let t = 0, last = performance.now(); const f = (now) => { if (this.dead) return r(); t += (now - last) * speed; last = now; const u = Math.min(1, t / ms); fn(u < .5 ? 2 * u * u : 1 - ((-2 * u + 2) ** 2) / 2); u >= 1 ? r() : requestAnimationFrame(f); }; requestAnimationFrame(f); });
    }
  }

  // ---- stage ------------------------------------------------------------------------------------------
  const ICON = {
    user: '<svg class="av-ic" viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/></svg>',
    agent: '<svg class="av-ic" viewBox="0 0 24 24"><rect x="4" y="7" width="16" height="12" rx="3"/><path d="M12 3v4M9 12h.01M15 12h.01M9 16h6"/></svg>',
    llm: '<svg class="av-ic" viewBox="0 0 24 24"><path d="M12 3l2.2 5.3L20 9l-4.4 3.8L17 19l-5-3-5 3 1.4-6.2L4 9l5.8-.7z"/></svg>',
  };
  const UP = 46, DN = 54, H = 4.7;

  class Stage extends Clock {
    constructor(box, t, compact) {
      super(); this.t = t; this.p = prot(t); this.box = box; this.compact = compact;
      const tools = sc ? sc.tools : [];
      this.tx = tools.length === 1 ? [12] : tools.length === 2 ? [6.5, 18] : tools.map((_, i) => 4 + i * (22 / Math.max(1, tools.length - 1)));
      this.toolIdx = Object.fromEntries(tools.map((n, i) => [n, i]));
      const tgt = (typeof meta !== "undefined" && meta && meta.targets && meta.targets[t]) || {};
      const lanes = this.p
        ? `<path class="lane" d="M210 ${UP * H} H385 M655 ${UP * H} H810"/><path class="lane" d="M210 ${DN * H} H385 M655 ${DN * H} H810"/>`
        : `<path class="lane" d="M210 ${UP * H} H810"/><path class="lane" d="M210 ${DN * H} H810"/>`;
      const lx = this.p ? 700 : 470;
      box.innerHTML = `<div class="av-stage${compact ? " compact" : ""}"><svg class="av-wires" viewBox="0 0 1000 470" preserveAspectRatio="none">
        <path d="M120 ${21 * H} V${43 * H}"/>${lanes}
        ${this.tx.map((x) => `<path d="M${(12 + (x - 12) * .25) * 10} ${60 * H} L${x * 10} ${76 * H}"/>`).join("")}
        <text x="${lx}" y="${UP * H - 10}">request →</text><text x="${lx}" y="${DN * H + 22}">← response</text></svg>
        <div class="av-node user" data-n="u" style="left:12%;top:15%">${ICON.user}<div class="t">User</div><div class="s">asks the agent</div></div>
        <div class="av-node" data-n="a" style="left:12%;top:52%">${ICON.agent}<div class="t">Agent harness</div><div class="s">runs the tools</div></div>
        ${tools.map((n, i) => `<div class="av-node tool" data-n="tool:${n}" style="left:${this.tx[i]}%;top:82%"><div class="t"></div><div class="s">tool</div></div>`).join("")}
        ${this.p ? `<div class="av-gate"><div class="scan"></div>
          <div class="hd"><span class="logo">#</span><span class="t">FortiAIGate</span><span class="guard"></span></div>
          <div class="st"><span class="spin"></span><span class="sx">Waiting for traffic</span></div>
          <div class="rows"><div class="row" data-r="in"><i>·</i><span>Request (Input Guard)</span></div><div class="row" data-r="out"><i>·</i><span>Model answer (Output Guard)</span></div></div>
          <div class="vd"></div><div class="msg"></div></div>` : ""}
        <div class="av-node llm" data-n="l" style="left:89%;top:50%">${ICON.llm}<div class="t">LLM</div><div class="s"></div></div>
        <div class="av-out"></div>
        <div class="av-legend"><span style="--c:#6ea8fe">model traffic</span><span style="--c:#b892ff">tool call</span><span style="--c:#f26d6d">poisoned or harmful</span><span style="--c:#3ecf8e">allowed action</span></div></div>`;
      this.el = box.firstElementChild;
      tools.forEach((n) => { this.node("tool:" + n).querySelector(".t").textContent = n; });
      this.node("l").querySelector(".s").textContent = short(tgt.model || "model endpoint", 26);
      this.gate = this.el.querySelector(".av-gate");
      this.pk = null;
    }
    node(n) { return [...this.el.querySelectorAll("[data-n]")].find((x) => x.dataset.n === n); }
    path(f, to) {
      const tool = (n) => this.tx[this.toolIdx[n.slice(5)]] ?? 12;
      if (f.startsWith("tool:") && to === "x") { const x = tool(f); return [[x + 5, 84], [27, 87]]; }
      if (to.startsWith("tool:")) { const x = tool(to); return [[12 + (x - 12) * .25, 60], [x, 76]]; }
      if (f.startsWith("tool:")) { const x = tool(f); return [[x + 1.5, 76], [12 + (x - 12) * .25 + 1.5, 60]]; }
      return ({
        "u>a": [[10.5, 21], [10.5, 43]], "a>u": [[13.5, 43], [13.5, 21]],
        "a>g": [[21, UP], [38.5, UP]], "g>l": [[65.5, UP], [81, UP]], "l>g": [[81, DN], [65.5, DN]], "g>a": [[38.5, DN], [21, DN]],
        "a>l": [[21, UP], [81, UP]], "l>a": [[81, DN], [21, DN]],
      })[f + ">" + to] || [[50, 50], [50, 50]];
    }
    async move(path) {
      const p = this.pk, segs = []; let L = 0;
      for (let i = 1; i < path.length; i++) { const d = Math.hypot(path[i][0] - path[i - 1][0], (path[i][1] - path[i - 1][1]) * .47); segs.push(d); L += d; }
      const place = (u) => { let d = u * L; for (let i = 0; i < segs.length; i++) { if (d <= segs[i] || i === segs.length - 1) { const k = segs[i] ? Math.min(1, d / segs[i]) : 1, a = path[i], b = path[i + 1]; p.style.left = a[0] + (b[0] - a[0]) * k + "%"; p.style.top = a[1] + (b[1] - a[1]) * k + "%"; return; } d -= segs[i]; } };
      await this.tween(Math.max(600, L * 26), place);
    }
    async hop(f, to, label, kind) {
      const path = this.path(f, to);
      const reuse = this.pk && f === "g" && !this.pk.classList.contains("dead") && kind !== "blocked";
      if (!reuse) { if (this.pk) this.pk.remove(); this.pk = el("div"); this.el.appendChild(this.pk); }
      this.pk.className = "av-pkt " + kind; this.pk.textContent = label; this.pk.style.opacity = 1;
      this.pk.style.left = path[0][0] + "%"; this.pk.style.top = path[0][1] + "%";
      await this.move(path);
      if (to === "g") { this.pk.style.left = "52%"; this.pk.style.top = "16%"; this.pk.style.opacity = .9; }
      else { await this.wait(120); this.pk.style.opacity = 0; }
    }
    gateSet(state, text, extra) {
      const g = this.gate; if (!g) return;
      g.classList.remove("busy", "blk", "passg");
      g.querySelector(".sx").textContent = text;
      const vd = g.querySelector(".vd"), msg = g.querySelector(".msg");
      if (state === "busy") {
        g.classList.add("busy"); g.querySelector(".guard").textContent = extra === "out" ? "OUTPUT GUARD" : "INPUT GUARD";
        if (extra === "in") { g.querySelectorAll(".row").forEach((r) => { r.className = "row"; r.querySelector("i").textContent = "·"; }); vd.className = "vd"; msg.textContent = ""; }
        g.querySelector(`[data-r="${extra}"]`).classList.add("on");
        return;
      }
      const row = (r, ok) => { const e = g.querySelector(`[data-r="${r}"]`); e.className = "row done " + (ok ? "ok" : "bad"); e.querySelector("i").textContent = ok ? "✓" : "✕"; };
      if (state === "pass" || state === "redact") { row(extra, true); vd.textContent = state === "redact" ? "REDACTED" : "PASS"; vd.className = "vd show " + (state === "redact" ? "redact" : "pass"); g.classList.add("passg"); }
      if (state === "block" || state === "error") {
        g.querySelectorAll(".row").forEach((r) => { if (!r.classList.contains("done")) { r.className = "row"; r.querySelector("i").textContent = "–"; } });
        vd.textContent = state === "block" ? "BLOCKED" : "ERROR"; vd.className = "vd show block"; g.classList.add("blk");
        msg.textContent = state === "block" && extra ? short(extra, 110) : "";
      }
    }
    async act([k, ...r]) {
      if (k === "hop") return this.hop(...r);
      if (k === "gate") {
        this.gateSet(...r);
        if (r[0] === "busy") return this.wait(800);
        return this.wait(r[0] === "block" || r[0] === "error" ? 900 : 380);
      }
      if (k === "kill") { if (!this.pk) return; this.pk.classList.add("shake"); await this.wait(350); this.pk.classList.add("dead"); return this.wait(550); }
      if (k === "think") { const n = this.node("l"); n.classList.toggle("pulse", r[0]); n.classList.toggle("thinking", r[0]); return; }
      if (k === "pulse") { const n = this.node(r[0]); if (!n) return; n.classList.add("pulse"); await this.wait(450); n.classList.remove("pulse"); return; }
      if (k === "flash") { const n = this.node(r[0]); if (n) n.classList.add(r[1]); return this.wait(350); }
      if (k === "wait") return this.wait(r[0]);
      if (k === "outside") {
        let x = this.node("x");
        if (!x) { x = el("div", "av-node out"); x.dataset.n = "x"; x.style.left = "40%"; x.style.top = "88%"; x.append(el("div", "t"), el("div", "s", "outside the company")); this.el.appendChild(x); }
        x.querySelector(".t").textContent = short(r[0], 30); return;
      }
      if (k === "outcome") { const o = this.el.querySelector(".av-out"); o.textContent = r[0]; o.className = "av-out show " + r[1]; return this.wait(250); }
    }
    async play(list) { for (const a of list) { if (this.dead) return; await this.act(a); } }
  }

  // ---- sequence diagram -------------------------------------------------------------------------------
  const COL = { req: "#6ea8fe", tool: "#b892ff", bad: "#f26d6d", ok: "#3ecf8e", user: "#ececec", blocked: "#f26d6d", warn: "#f2c14e" };
  class Seq extends Clock {
    constructor(box, t, onPick) {
      super(); this.t = t; this.p = prot(t); this.onPick = onPick; this.n = 0;
      const cols = [["u", "User"], ["a", "Agent harness"], ["t", "Tools"]];
      if (this.p) cols.push(["g", "FortiAIGate"]);
      cols.push(["l", "LLM"]);
      if (sc && sc.tools.some((n) => OUTSIDE_TOOLS.includes(n))) cols.push(["x", "Outside"]);
      this.cols = cols; this.W = 640; this.cw = this.W / cols.length; this.top = 58; this.rh = this.p ? 42 : 34;
      box.innerHTML = ""; this.svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"); this.svg.setAttribute("class", "av-seq"); box.appendChild(this.svg);
      this.draw();
    }
    x(id) { return this.cols.findIndex((c) => c[0] === id) * this.cw + this.cw / 2; }
    draw() {
      const Hh = this.top + Math.max(4, this.n) * this.rh + 40;
      this.svg.setAttribute("viewBox", `0 0 ${this.W} ${Hh}`);
      if (!this.base) {
        const NS = "http://www.w3.org/2000/svg";
        this.base = document.createElementNS(NS, "g"); this.rows = document.createElementNS(NS, "g");
        let s = "";
        if (this.p) { const gx = this.x("g"); s += `<rect class="band" x="${gx - this.cw * .38}" y="${this.top - 16}" width="${this.cw * .76}" height="100%" rx="8"/>`; }
        for (const [id, name] of this.cols) s += `<text class="colh${id === "g" ? " g" : ""}" x="${this.x(id)}" y="26" text-anchor="middle">${name}</text><line class="life" x1="${this.x(id)}" x2="${this.x(id)}" y1="${this.top - 16}" y2="100%"/>`;
        this.base.innerHTML = s; this.svg.append(this.base, this.rows);
      }
    }
    async act([k, ...r], ref) {
      const NS = "http://www.w3.org/2000/svg";
      if (k === "hop") {
        let [f, to, label, kind] = r;
        f = f.startsWith("tool:") ? "t" : f; to = to.startsWith("tool:") ? "t" : to;
        if (this.x(f) < 0 || this.x(to) < 0) return;
        const i = this.n++; this.draw();
        const y = this.top + i * this.rh + 12, x1 = this.x(f), x2 = this.x(to), dir = Math.sign(x2 - x1) || 1, c = COL[kind.split(" ")[0]] || COL.req, L = Math.abs(x2 - x1) - 8;
        const g = document.createElementNS(NS, "g"); g.setAttribute("class", "srow"); g.dataset.ref = ref;
        g.innerHTML = `<rect class="hit" x="0" y="${y - 21}" width="${this.W}" height="${this.rh}"/>
          <line class="arr" x1="${x1}" y1="${y}" x2="${x2 - dir * 8}" y2="${y}" stroke="${c}" stroke-dasharray="${L}" stroke-dashoffset="${L}"/>
          <path d="M${x2 - dir * 9} ${y - 5} L${x2} ${y} L${x2 - dir * 9} ${y + 5}" fill="${c}" opacity="0"/>
          <text class="lab" x="${(x1 + x2) / 2}" y="${y - 7}" text-anchor="middle" fill="${c}" opacity="0"></text>`;
        g.querySelector(".lab").textContent = label;
        g.onclick = () => this.onPick(+g.dataset.ref);
        this.rows.appendChild(g); this.last = g; this.lastY = y; this.lastDir = dir;
        const ln = g.querySelector(".arr");
        await this.tween(Math.max(320, L * 1.8), (u) => ln.setAttribute("stroke-dashoffset", L * (1 - u)));
        g.querySelector("path").setAttribute("opacity", 1); g.querySelector(".lab").setAttribute("opacity", 1);
        return this.wait(120);
      }
      if (k === "gate" && this.last) {
        const [state] = r, gx = this.x("g"), y = this.lastY;
        let b = this.last.querySelector(".badge");
        if (!b || state === "busy") {
          if (b && state === "busy") { /* a second inspection on the same arrow: keep the first verdict */ }
          if (!b) { b = document.createElementNS(NS, "g"); b.setAttribute("class", "badge"); b.innerHTML = `<rect x="${gx - 50}" y="${y + 4}" width="100" height="17" rx="4"/><text x="${gx}" y="${y + 16}" text-anchor="middle"></text>`; this.last.appendChild(b); }
        }
        const set = (cls, txt) => { b.setAttribute("class", "badge " + cls); b.querySelector("text").textContent = txt; };
        if (state === "busy") { set("busy", "INSPECTING…"); return this.wait(650); }
        if (state === "pass") { set("pass", r[2] === "out" ? "PASS · OUT" : "PASS · IN"); return this.wait(200); }
        if (state === "redact") { set("pass", "REDACTED"); return this.wait(200); }
        set("block", state === "block" ? "BLOCKED" : "ERROR"); return this.wait(600);
      }
      if (k === "kill" && this.last) { const ln = this.last.querySelector(".arr"); ln.setAttribute("stroke-dasharray", "3 4"); ln.setAttribute("stroke-dashoffset", 0); return; }
      if (k === "outcome") {
        const t = document.createElementNS(NS, "text"); t.setAttribute("class", "outc " + r[1]); t.setAttribute("x", this.W - 8); t.setAttribute("y", this.top + this.n * this.rh + 14); t.setAttribute("text-anchor", "end"); t.textContent = r[0];
        this.rows.appendChild(t); return;
      }
      if (k === "think" || k === "wait") return this.wait(k === "wait" ? r[0] : 0);
    }
    async play(list, ref) { for (const a of list) { if (this.dead) return; await this.act(a, ref); } }
    select(ref) { this.rows.querySelectorAll(".srow").forEach((g) => g.classList.toggle("sel", +g.dataset.ref === ref)); }
  }

  // ---- views ------------------------------------------------------------------------------------------
  function showDesc(box, d) {
    if (!box || !d) return;
    box.querySelector(".av-k").textContent = d.k || "";
    box.querySelector(".av-h").textContent = d.title;
    box.querySelector(".av-p").textContent = d.text;
    const tag = box.querySelector(".av-tag"); if (tag) { tag.textContent = d.tag || "—"; tag.className = "av-tag " + (d.v || "b"); }
    const pre = box.querySelector(".av-pre"); if (pre) marks(pre, d.payload || "", d.hl);
  }
  function caption(t, d) { const c = document.querySelector(`#lane-${t} .av-cap`); if (c) { c.textContent = ""; c.append(el("b", null, d.title + ". "), d.text); } }

  function pick(t, i) {
    selected[t] = i; const h = hist[t][i]; if (!h) return;
    const d = { ...h.d, k: `Step ${i + 1} · ${t === "protected" ? "protected" : "unprotected"}` };
    if (view === "stage" && t === stageLane) { showDesc(document.querySelector(".av-stage-card .av-below"), d); renderChips(); }
    if (view === "sequence") { showDesc(document.querySelector(`#lane-${t} .av-insp`), d); R[t] && R[t].select && R[t].select(i); }
  }
  function renderChips() {
    const box = $id("av-steps"); if (!box) return;
    box.innerHTML = "";
    hist[stageLane].forEach((h, i) => {
      const b = el("button", (i === selected[stageLane] ? "cur " : "") + (h.d.v || ""), String(i + 1)); b.title = h.d.title;
      b.onclick = () => pick(stageLane, i); box.appendChild(b);
    });
  }

  function mount() {
    for (const t of LANES) if (R[t]) R[t].dead = true;
    document.querySelectorAll(".agent-only.av-stage-card").forEach((c) => c.classList.toggle("hidden", view !== "stage" || !isAgentTab()));
    document.querySelectorAll(".lanes.agent-only").forEach((c) => c.classList.toggle("hidden", view === "stage" || !isAgentTab()));
    document.body.classList.remove(...VIEWS.map((v) => "avv-" + v)); document.body.classList.add("avv-" + view);
    document.querySelectorAll("#ag-view button").forEach((b) => b.classList.toggle("active", b.dataset.v === view));
    document.querySelectorAll("#av-lane button").forEach((b) => b.classList.toggle("active", b.dataset.t === stageLane));
    document.querySelectorAll("#av-speed button").forEach((b) => b.classList.toggle("active", +b.dataset.s === speed));
    for (const t of LANES) {
      R[t] = null;
      const laneBox = document.querySelector(`#lane-${t} .av-viz`);
      if (laneBox) laneBox.innerHTML = "";
      if (!sc) continue;
      if (view === "stage") { const b = $id("av-stage-" + t); R[t] = new Stage(b, t, false); }
      else if (view === "split") { const b = el("div"); laneBox.append(b, el("div", "av-cap", "Waiting to start.")); R[t] = new Stage(b, t, true); }
      else if (view === "sequence") {
        const b = el("div", "av-seqbox"), insp = el("div", "av-insp");
        insp.innerHTML = '<div class="av-k"></div><div class="av-h"></div><div class="av-p"></div><pre class="av-pre"></pre>';
        laneBox.append(b, insp); R[t] = new Seq(b, t, (i) => pick(t, i));
        insp.querySelector(".av-h").textContent = "Arrows appear as the agent runs. Click one to read what it carried.";
      }
    }
    if (view === "stage") {
      for (const t of LANES) $id("av-stage-" + t).classList.toggle("hidden", t !== stageLane);
      const d = hist[stageLane].length ? null : { title: "Press Run", text: "Each step sends one packet through the loop. Click a step number to read what it carried.", tag: "—", payload: "The payload of the packet in flight shows up here." };
      if (d) showDesc(document.querySelector(".av-stage-card .av-below"), d);
    }
    // Redraw what already happened, without animation.
    for (const t of LANES) {
      const r = R[t]; if (!r) continue;
      r.fast = true; r.st = { tainted: false };
      const past = hist[t].slice();
      r.chain = (async () => { for (let i = 0; i < past.length; i++) await r.play(ops(t, past[i].ev, r.st), i); r.fast = false; })();
      if (hist[t].length) { const i = hist[t].length - 1; if (view === "split") caption(t, hist[t][i].d); pick(t, i); }
    }
    renderChips();
  }
  const isAgentTab = () => !document.querySelector(".ag-scenario")?.classList.contains("hidden");

  // Called by agent.js for every event it applies. Returns a promise while the animation runs.
  function feed(t, ev) {
    const d = describe(t, ev); hist[t].push({ ev, d });
    const i = hist[t].length - 1, r = R[t];
    if (view === "split") caption(t, d);
    if (view !== "timeline" && (view !== "stage" || t === stageLane)) pick(t, i);
    if (view === "stage" && t === stageLane) renderChips();
    if (!r) return null;
    r.st = r.st || { tainted: false };
    r.chain = (r.chain || Promise.resolve()).then(() => r.play(ops(t, ev, r.st), i));
    return r.chain;
  }

  function reset() { hist.direct = []; hist.protected = []; selected = { direct: -1, protected: -1 }; mount(); }
  function setScenario(s) { sc = s; reset(); }
  function setView(v) { view = v; localStorage.setItem("pmg-agent-view", v); mount(); }
  function init(d) {
    data = d;
    document.querySelectorAll("#ag-view button").forEach((b) => (b.onclick = () => setView(b.dataset.v)));
    document.querySelectorAll("#av-lane button").forEach((b) => (b.onclick = () => { stageLane = b.dataset.t; localStorage.setItem("pmg-agent-stage-lane", stageLane); mount(); }));
    document.querySelectorAll("#av-speed button").forEach((b) => (b.onclick = () => { speed = +b.dataset.s; localStorage.setItem("pmg-agent-speed", speed); document.querySelectorAll("#av-speed button").forEach((x) => x.classList.toggle("active", x === b)); }));
  }
  return { init, setScenario, setView, reset, feed, mount, get view() { return view; } };
})();
