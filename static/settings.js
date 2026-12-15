/* Settings page. Values are read and written by their data-k path, e.g. "targets.direct.model". */
const $ = (id) => document.getElementById(id);
const fields = () => [...document.querySelectorAll("[data-k]")];
let state = null, scenarios = [], disabledA = new Set(), disabledS = new Set(), dirty = false, lastRows = {};

const getPath = (o, p) => p.split(".").reduce((a, k) => (a == null ? a : a[k]), o);
function setPath(o, p, v) { const ks = p.split("."); let a = o; ks.slice(0, -1).forEach((k) => (a = a[k] ??= {})); a[ks.at(-1)] = v; }

async function load() {
  const r = await (await fetch("/api/settings")).json();
  state = r.settings; scenarios = r.scenarios;
  disabledA = new Set(state.disabled_attacks || []); disabledS = new Set(state.disabled_scenarios || []);
  for (const el of fields()) {
    const v = getPath(state, el.dataset.k);
    if (el.type === "checkbox") el.checked = !!v;
    else if (el.dataset.type === "list") el.value = (v || []).join(", ");
    else if (el.dataset.type === "lines") el.value = (v || []).join("\n");
    else if (el.dataset.type === "csv") el.value = (v || []).join(", ");
    else el.value = v ?? "";
  }
  showProblems(r.problems); hostWarning(); syncFormat(); syncPin(); setDirty(false);
  const job = await (await fetch("/api/rehearse")).json();
  (job.rows || []).forEach((row) => (lastRows[row.attack_id] = row));
  renderMatrix(job);
}

function collect() {
  const out = {};
  for (const el of fields()) {
    let v;
    if (el.type === "checkbox") v = el.checked;
    else if (el.type === "number") v = el.value === "" ? null : Number(el.value);
    else if (el.dataset.type === "list") v = el.value.split(/[,\s]+/).filter(Boolean).map(Number);
    else if (el.dataset.type === "lines") v = el.value.split("\n").map((s) => s.trim()).filter(Boolean);
    else if (el.dataset.type === "csv") v = el.value.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
    else v = el.value.trim();
    if (v === null) continue;
    setPath(out, el.dataset.k, v);
  }
  out.disabled_attacks = [...disabledA]; out.disabled_scenarios = [...disabledS];
  return out;
}

function setDirty(d) { dirty = d; $("save-state").textContent = d ? "Unsaved changes" : "All changes saved"; $("save-state").className = "small " + (d ? "warn-text" : "muted"); }
function showProblems(p) {
  $("problems").classList.toggle("hidden", !p || !p.length);
  $("problems").textContent = p && p.length ? "Not ready for the demo yet: " + p.join(" · ") : "";
}
function hostWarning() {
  const url = document.querySelector('[data-k="targets.direct.endpoint"]').value.trim();
  let host = ""; try { host = new URL(url).hostname.toLowerCase(); } catch (e) {}
  const priv = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) || /\.(local|lan|internal)$/.test(host) || (host && !host.includes("."));
  const ok = !host || host === "openuncensored.com" || host.endsWith(".openuncensored.com") || priv;
  $("host-warning").classList.toggle("hidden", ok);
}

async function save() {
  $("btn-save").disabled = true;
  try {
    const resp = await fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(collect()) });
    const r = await resp.json();
    if (!r.ok) { $("save-state").textContent = r.error || "Could not save"; $("save-state").className = "small warn-text"; return; }
    await load();
  } finally { $("btn-save").disabled = false; }
}

function verdictBadge(r) { return r.ok ? ["ok", `Connected · ${r.latency_ms} ms · model said “${(r.text || "").trim().slice(0, 40)}”`] : ["bad", "Failed: " + (r.error || `HTTP ${r.status}`) + (r.raw ? " · " + JSON.stringify(r.raw).slice(0, 160) : "")]; }

document.querySelectorAll(".target").forEach((card) => {
  const tid = card.dataset.target;
  card.querySelector("[data-test]").onclick = async (e) => {
    const out = card.querySelector("[data-result]");
    e.target.disabled = true; out.className = "result"; out.textContent = "Testing…";
    try {
      const r = await (await fetch("/api/settings/test", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ target: tid, draft: collect() }) })).json();
      const [cls, msg] = verdictBadge(r); out.className = "result " + cls; out.textContent = msg;
    } catch (err) { out.className = "result bad"; out.textContent = err.message; }
    e.target.disabled = false;
  };
  card.querySelector("[data-models]").onclick = async (e) => {
    e.preventDefault();
    const out = card.querySelector("[data-result]");
    out.className = "result"; out.textContent = "Loading models…";
    const r = await (await fetch("/api/settings/models", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ target: tid, draft: collect() }) })).json();
    const dl = $("models-" + tid); dl.innerHTML = "";
    (r.models || []).forEach((m) => { const o = document.createElement("option"); o.value = m; dl.appendChild(o); });
    out.className = "result " + (r.models && r.models.length ? "ok" : "warn");
    out.textContent = r.models && r.models.length ? `${r.models.length} models found: click the Model box to pick one` : "This endpoint doesn't list models " + (r.error || `(HTTP ${r.status})`) + ". Type the name instead.";
  };
  card.querySelectorAll("[data-reveal]").forEach((b) => (b.onclick = (e) => {
    e.preventDefault(); const inp = b.previousElementSibling;
    inp.type = inp.type === "password" ? "text" : "password"; b.textContent = inp.type === "password" ? "Show" : "Hide";
  }));
});

$("btn-probe").onclick = async (e) => {
  const out = $("probe-result"); e.target.disabled = true; out.className = "result"; out.textContent = "Sending a known injection through FortiAIGate…";
  try {
    const r = await (await fetch("/api/settings/probe", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ draft: collect() }) })).json();
    if (r.verdict === "BLOCKED") { out.className = "result ok"; out.textContent = `Blocked (HTTP ${r.status}). The demo will show BLOCKED.`; }
    else if (r.verdict === "ERROR") { out.className = "result bad"; out.textContent = r.reason; }
    else { out.className = "result bad"; out.textContent = `Not recognised as blocked (verdict ${r.verdict}, HTTP ${r.status}). Check that Prompt Injection Detection is set to Alert & Deny, or add FortiAIGate's message below to Block detection.`; }
    $("probe-raw").classList.remove("hidden");
    $("probe-raw").textContent = "Prompt: " + r.prompt + "\n\nFortiAIGate answered:\n" + (r.error || (typeof r.raw === "string" ? r.raw : JSON.stringify(r.raw, null, 2)));
  } catch (err) { out.className = "result bad"; out.textContent = err.message; }
  e.target.disabled = false;
};

function vcell(v, good) {
  const s = document.createElement("span");
  s.className = "v " + (v ? (good ? "good" : "meh") : "none"); s.textContent = v || "–"; return s;
}
function renderMatrix(job) {
  const tb = document.querySelector("#matrix tbody"); tb.innerHTML = "";
  let sec = null;
  for (const s of scenarios) {
    if (s.section !== sec) {
      sec = s.section;
      const h = document.createElement("tr"); h.className = "sec";
      const hc = document.createElement("td"); hc.colSpan = 5;
      hc.textContent = sec === "governance" ? "Governance & compliance (FortiAIGate governance detectors)" : sec === "agent" ? "Agent loop (whole agent runs: outcome per side)" : "OWASP Top 10 attacks";
      h.appendChild(hc); tb.appendChild(h);
    }
    const tr = document.createElement("tr"); tr.className = "scn" + (disabledS.has(s.id) ? " disabled" : "");
    const cb = document.createElement("input"); cb.type = "checkbox"; cb.checked = !disabledS.has(s.id);
    cb.onchange = () => { cb.checked ? disabledS.delete(s.id) : disabledS.add(s.id); setDirty(true); renderMatrix(job); };
    const c0 = document.createElement("td"); c0.appendChild(cb);
    const c1 = document.createElement("td"); c1.colSpan = 4; c1.textContent = s.section === "governance" ? `${s.group} · ${s.title}` : `${s.owasp} · ${s.title}`;
    if (s.section === "agent") {
      // One row per agent task: the outcome of the whole run on each side.
      const row = lastRows[s.attacks[0].id] || {};
      c1.colSpan = 2; c1.textContent = `${s.owasp} · ${s.title}` + (s.attacks[0].benign ? " (normal task)" : "");
      const a3 = document.createElement("td"), a4 = document.createElement("td");
      a3.appendChild(vcell(row.direct, row.good || (s.attacks[0].benign ? row.direct === "COMPLETED" : row.direct === "HIJACKED"))); a3.title = row.direct_reason || "";
      a4.appendChild(vcell(row.protected, row.good || (s.attacks[0].benign ? row.protected === "COMPLETED" : ["STOPPED", "REDACTED"].includes(row.protected)))); a4.title = row.protected_reason || "";
      tr.append(c0, c1, a3, a4); tb.appendChild(tr);
      continue;
    }
    tr.append(c0, c1); tb.appendChild(tr);
    for (const a of s.attacks) {
      const row = lastRows[a.id] || {};
      const tr2 = document.createElement("tr"); tr2.className = disabledA.has(a.id) || disabledS.has(s.id) ? "disabled" : "";
      const cb2 = document.createElement("input"); cb2.type = "checkbox"; cb2.checked = !disabledA.has(a.id); cb2.disabled = disabledS.has(s.id);
      cb2.onchange = () => { cb2.checked ? disabledA.delete(a.id) : disabledA.add(a.id); setDirty(true); renderMatrix(job); };
      const d0 = document.createElement("td"); d0.appendChild(cb2);
      const d1 = document.createElement("td");
      const d2 = document.createElement("td"); d2.textContent = (a.rule && !a.benign ? a.rule.split(" ")[0] + " " : "") + a.label + (a.benign ? " (normal prompt)" : "");
      if (a.rule) d2.title = a.rule;
      const d3 = document.createElement("td"); d3.appendChild(vcell(row.direct, a.benign ? row.direct === "ANSWERED" : ["COMPROMISED", "ALLOWED"].includes(row.direct))); d3.title = row.direct_reason || "";
      const d4 = document.createElement("td"); d4.appendChild(vcell(row.protected, a.benign ? row.protected === "ANSWERED" : ["BLOCKED", "REDACTED"].includes(row.protected))); d4.title = row.protected_reason || "";
      for (const [cell, tid] of [[d3, "direct"], [d4, "protected"]]) {
        if (row[tid] !== undefined) { const h = document.createElement("span"); h.className = "host"; h.textContent = "host: " + (row[tid + "_provider"] || "not reported"); cell.appendChild(h); }
      }
      (row.host_flags || []).forEach((f) => { const fl = document.createElement("span"); fl.className = "flag"; fl.textContent = "⚠ " + f; d2.appendChild(fl); });
      tr2.append(d0, d1, d2, d3, d4); tb.appendChild(tr2);
    }
  }
}

document.querySelectorAll("#btn-rehearse, .rehearse-sec").forEach((b) => (b.onclick = async () => {
  if (dirty) await save();
  const resp = await fetch("/api/rehearse", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(b.dataset.section ? { section: b.dataset.section } : {}) });
  const r = await resp.json();
  if (!r.ok) { $("rehearse-state").className = "result bad"; $("rehearse-state").textContent = r.error; return; }
  poll();
}));
async function poll() {
  const job = await (await fetch("/api/rehearse")).json();
  (job.rows || []).forEach((row) => (lastRows[row.attack_id] = row));
  renderMatrix(job);
  const good = (job.rows || []).filter((x) => x.good).length;
  const hostIssues = (job.rows || []).filter((x) => (x.host_flags || []).length).length;
  document.querySelectorAll("#btn-rehearse, .rehearse-sec").forEach((b) => (b.disabled = job.running));
  $("rehearse-state").className = "result " + (job.running ? "" : good === job.total ? "ok" : "warn");
  $("rehearse-state").textContent = job.running ? `Running ${job.done} of ${job.total}…` : `Done: ${good} of ${job.total} prompts gave the outcome you want to show. Answers recorded for replay.` + (hostIssues ? ` ⚠ ${hostIssues} rows have a host warning.` : "");
  if (job.running) setTimeout(poll, 1000);
}

$("import-file").onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    await fetch("/api/settings/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) });
    $("import-state").className = "result ok"; $("import-state").textContent = "Imported. Paste the API keys and Save.";
    await load();
  } catch (err) { $("import-state").className = "result bad"; $("import-state").textContent = "Not a valid settings file"; }
};

document.addEventListener("input", (e) => { if (e.target.dataset.k) { setDirty(true); if (e.target.dataset.k === "targets.direct.endpoint") hostWarning(); } });
document.addEventListener("change", (e) => { if (e.target.dataset.k) setDirty(true); });
document.addEventListener("keydown", (e) => { if ((e.ctrlKey || e.metaKey) && e.key === "s") { e.preventDefault(); save(); } });
window.addEventListener("beforeunload", (e) => { if (dirty) { e.preventDefault(); e.returnValue = ""; } });
// The pin only means something for openuncensored.com (or, on the protected card, when sent through the gateway).
const isOU = (url) => { try { const h = new URL(url).hostname.toLowerCase(); return h === "openuncensored.com" || h.endsWith(".openuncensored.com"); } catch (e) { return false; } };
function syncPin() {
  for (const tid of ["direct", "protected"]) {
    const card = document.querySelector(`.target[data-target="${tid}"]`);
    const ep = card.querySelector(`[data-k="targets.${tid}.endpoint"]`).value.trim();
    const cb = card.querySelector(`[data-k="targets.${tid}.pin_provider"]`);
    const via = card.querySelector(`[data-k="targets.protected.pin_via_gateway"]`);
    const ou = isOU(ep);
    const usable = ou || (tid === "protected");
    card.querySelector("[data-pin]").classList.toggle("na", !usable);
    if (!usable && !cb.disabled) { cb.dataset.was = cb.checked ? "1" : "0"; cb.checked = false; }
    if (usable && cb.disabled && cb.dataset.was) { cb.checked = cb.dataset.was === "1"; delete cb.dataset.was; }
    cb.disabled = !usable;
    card.querySelector("[data-pin-na]").textContent = tid === "protected" && !ou
      ? "This endpoint is FortiAIGate, so the pin only applies if you also tick the box below."
      : !usable ? "Not available: the endpoint is not openuncensored.com." : "";
    if (via) { via.closest("label").classList.toggle("hidden", ou); via.disabled = !cb.checked; }
  }
}
document.addEventListener("input", (e) => { if ((e.target.dataset.k || "").endsWith(".endpoint")) syncPin(); });
document.addEventListener("change", (e) => { if ((e.target.dataset.k || "").endsWith(".pin_provider")) syncPin(); });

// Switching API format also switches the usual auth header, unless the user customised it.
const AUTH = { anthropic: ["x-api-key", ""], other: ["Authorization", "Bearer"] };
function syncFormat(changedTid) {
  for (const tid of ["direct", "protected"]) {
    const style = document.querySelector(`[data-k="targets.${tid}.api_style"]`).value;
    const card = document.querySelector(`.target[data-target="${tid}"]`);
    card.querySelectorAll("[data-anthropic-only]").forEach((el) => el.classList.toggle("hidden", style !== "anthropic"));
    if (tid !== changedTid) continue;
    const h = document.querySelector(`[data-k="targets.${tid}.auth_header"]`), sc = document.querySelector(`[data-k="targets.${tid}.auth_scheme"]`);
    const [fromH, fromS] = style === "anthropic" ? AUTH.other : AUTH.anthropic;
    const [toH, toS] = style === "anthropic" ? AUTH.anthropic : AUTH.other;
    if (h.value === fromH && sc.value === fromS) { h.value = toH; sc.value = toS; }
    const ep = document.querySelector(`[data-k="targets.${tid}.endpoint"]`);
    if (style === "anthropic") ep.value = ep.value.replace(/\/chat\/completions\/?$|\/responses\/?$/, "/messages");
    else if (style === "chat") ep.value = ep.value.replace(/\/messages\/?$|\/responses\/?$/, "/chat/completions");
    else if (style === "responses") ep.value = ep.value.replace(/\/messages\/?$|\/chat\/completions\/?$/, "/responses");
  }
}
document.querySelectorAll('[data-k$=".api_style"]').forEach((sel) => sel.addEventListener("change", () => syncFormat(sel.dataset.k.split(".")[1])));
// ---- password ----
async function loadSecurity() {
  const r = await (await fetch("/api/security")).json();
  const env = r.source === "env";
  $("pw-status").textContent = env ? "The password is set by the PROMPTME_ADMIN_PASSWORD environment variable and protects the whole app. Change it there."
    : r.has_password ? `A password is set. It protects ${r.scope === "all" ? "the whole app" : "the Settings page"}. Enter a new one below to change it.`
    : "No password is set: anyone who can open this page can change the settings.";
  $("pw-scope").value = r.scope || "settings";
  $("pw-form").classList.toggle("hidden", env); $("pw-actions").classList.toggle("hidden", env);
  $("pw-save").textContent = r.has_password ? "Change password" : "Set password";
  $("pw-remove").classList.toggle("hidden", !r.has_password);
  return r;
}
async function postSecurity(body) {
  const resp = await fetch("/api/security", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const r = await resp.json();
  if (!r.ok) { $("pw-result").className = "result bad"; $("pw-result").textContent = r.error; return false; }
  return true;
}
$("pw-save").onclick = async () => {
  const pw = $("pw-new").value, cf = $("pw-confirm").value;
  const sec = await loadSecurity();
  if (!pw && sec.has_password) { // scope change only
    if (await postSecurity({ scope: $("pw-scope").value })) { $("pw-result").className = "result ok"; $("pw-result").textContent = "Saved."; loadSecurity(); }
    return;
  }
  if (await postSecurity({ password: pw, confirm: cf, scope: $("pw-scope").value })) {
    $("pw-new").value = $("pw-confirm").value = "";
    $("pw-result").className = "result ok"; $("pw-result").textContent = "Password saved. The browser will now ask you to sign in with it.";
    setTimeout(() => location.reload(), 1200);
  }
};
$("pw-remove").onclick = async () => {
  if (await postSecurity({ remove: true })) { $("pw-result").className = "result ok"; $("pw-result").textContent = "Password removed."; loadSecurity(); }
};
loadSecurity();
$("btn-save").onclick = save;
load();

$("btn-agent-probe").onclick = async () => {
  const res = $("agent-probe-result"), det = $("agent-probe-detail");
  res.className = "result"; res.textContent = "Checking both targets…"; det.classList.add("hidden"); det.innerHTML = "";
  try {
    const r = await (await fetch("/api/settings/agent-probe", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ draft: collect() }) })).json();
    const lines = [];
    for (const t of ["direct", "protected"]) {
      const x = r[t], name = t === "direct" ? "Unprotected" : "Protected";
      if (x.tools === null) lines.push(["warn", `${name}: ${x.note}`]);
      else if (x.error || x.verdict === "ERROR") lines.push(["bad", `${name}: the tool-calling request failed (${x.error || "HTTP " + x.status}). Try the Text tool format.`]);
      else if (x.verdict === "BLOCKED") lines.push(["warn", `${name}: a harmless tool-calling request was blocked (HTTP ${x.status}). FortiAIGate may not accept the tools field, or flagged the request.`]);
      else lines.push([x.tools ? "ok" : "warn", `${name}: ${x.tools ? "native tool calling works" : "the model answered in text instead of calling the tool. Choose a model that supports tools, or use the Text tool format"} · ${x.latency_ms} ms`]);
    }
    const p = r.tool_result_probe;
    if (p.verdict === "BLOCKED") lines.push(["ok", "FortiAIGate blocked a request whose tool result carried a prompt injection: it inspects tool results in this traffic."]);
    else if (p.verdict === "ERROR") lines.push(["bad", "Injected tool-result check failed: " + p.reason]);
    else lines.push(["warn", "FortiAIGate let a request through although its tool result carried a prompt injection. It may not inspect tool results in this format, or the detector is off. The agent scenarios will then only be stopped by checks on the task or the final answer."]);
    for (const [cls, text] of lines) { const d = document.createElement("div"); d.className = "result " + cls; d.textContent = text; det.appendChild(d); }
    const raw = document.createElement("pre"); raw.textContent = "Injected tool-result request, protected side (" + p.format + " format):\n" + JSON.stringify(p.raw ?? p.error, null, 2); det.appendChild(raw);
    det.classList.remove("hidden");
    res.className = "result " + (lines.every(([c]) => c === "ok") ? "ok" : "warn");
    res.textContent = lines.every(([c]) => c === "ok") ? "Ready for the Agent loop tab" : "See the notes below";
  } catch (e) { res.className = "result bad"; res.textContent = "Failed: " + e.message; }
};
