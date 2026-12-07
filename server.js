// MaxRace data server.
// Opens the NMEA 0183 source over TCP or UDP (a browser cannot) and hands each
// sentence to the dashboard page over Server-Sent Events. It also serves the
// page itself, so other devices on the boat network can open the same dash.
//
// Used inside the desktop app (main.js), or on its own:
//   node server.js [--port 8765] [--source tcp:192.168.1.50:10110 | udp::10110]

"use strict";
const http = require("http");
const net = require("net");
const dgram = require("dgram");
const fs = require("fs");
const os = require("os");
const path = require("path");
const scan = require("./scan");

const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".woff2": "font/woff2", ".png": "image/png", ".json": "application/json", ".js": "text/javascript; charset=utf-8", ".m4a": "audio/mp4", ".mp4": "video/mp4" };

function createSource(log) {
  const clients = new Set();
  const status = { connected: false, error: "not configured", lines: 0, source: null };
  let gen = 0, sock = null, timer = null;

  function broadcast(event, data) {
    const msg = event === "message" ? `data: ${data}\n\n` : `event: ${event}\ndata: ${data}\n\n`;
    for (const res of clients) { try { res.write(msg); } catch (e) { clients.delete(res); } }
  }
  function setStatus(connected, error) {
    status.connected = connected; status.error = error;
    broadcast("status", JSON.stringify(status));
  }
  function emitLines(state, chunk) {
    state.buf += chunk.toString("latin1");
    const lines = state.buf.split("\n"); state.buf = lines.pop();
    for (const raw of lines) {
      const line = raw.trim();
      if (line) { status.lines++; broadcast("message", line); }
    }
    if (state.buf.length > 65536) state.buf = "";
  }
  function stop() {
    gen++;
    if (timer) { clearTimeout(timer); timer = null; }
    if (sock) { try { sock.destroy ? sock.destroy() : sock.close(); } catch (e) {} sock = null; }
  }
  function retry(g, proto, host, port, err) {
    if (g !== gen) return;
    log(`${proto.toUpperCase()} ${host || "*"}:${port} - ${err}; retrying in 3 s`);
    setStatus(false, String(err));
    timer = setTimeout(() => { if (g === gen) open(g, proto, host, port); }, 3000);
  }
  function open(g, proto, host, port) {
    const state = { buf: "" };
    if (proto === "tcp") {
      const s = net.connect({ host, port });
      sock = s;
      s.setTimeout(30000);
      s.on("connect", () => { if (g === gen) { setStatus(true, null); log(`connected to TCP ${host}:${port}`); } });
      s.on("data", (d) => { if (g === gen) emitLines(state, d); });
      s.on("timeout", () => s.destroy(new Error("no data for 30 s")));
      let failed = false;
      const fail = (e) => { if (failed) return; failed = true; s.destroy(); retry(g, proto, host, port, e && e.message ? e.message : "connection closed by the source"); };
      s.on("error", fail);
      s.on("close", () => fail(null));
    } else {
      const s = dgram.createSocket({ type: "udp4", reuseAddr: true });
      sock = s;
      s.on("message", (d, rinfo) => {
        if (g !== gen) return;
        if (host && rinfo.address !== host) return;
        emitLines(state, d.length && d[d.length - 1] === 10 ? d : Buffer.concat([d, Buffer.from("\n")]));
      });
      s.on("error", (e) => { try { s.close(); } catch (x) {} retry(g, proto, host, port, e.message); });
      s.bind(port, () => { if (g === gen) { setStatus(true, null); log(`listening for UDP on port ${port}` + (host ? ` from ${host}` : "")); } });
    }
  }
  function configure(proto, host, port) {
    stop();
    status.source = { proto, host, port };
    setStatus(false, "connecting");
    open(gen, proto, host, port);
  }
  return { clients, status, configure, stop };
}

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === "IPv4" && !a.internal) out.push(a.address);
  }
  return out;
}

function startServer(opts) {
  const o = Object.assign({ port: 8765, host: "0.0.0.0", root: __dirname, page: "maxrace.html", log: (m) => console.log("[maxrace] " + m),
    // finished races are written here; the desktop app passes Documents/MaxRace/Races and a PDF maker
    raceDir: path.join(os.homedir(), "Documents", "MaxRace", "Races"), makePdf: null, reveal: null,
    // boats, course and start line shared by every screen that opens this program (PC, phones, tablets)
    sharedFile: path.join(os.homedir(), "Documents", "MaxRace", "shared.json") }, opts || {});
  let shared = { ver: 0, data: {} };
  try { shared = JSON.parse(fs.readFileSync(o.sharedFile, "utf8")); if (!shared.data) shared = { ver: 0, data: {} }; } catch (e) {}
  let saveT = null;
  const persist = () => {
    clearTimeout(saveT);
    saveT = setTimeout(() => {
      try { fs.mkdirSync(path.dirname(o.sharedFile), { recursive: true }); fs.writeFileSync(o.sharedFile, JSON.stringify(shared)); }
      catch (e) { o.log("could not save shared settings: " + e.message); }
    }, 300);
  };
  const source = createSource(o.log);

  const json = (res, obj, code) => {
    const body = JSON.stringify(obj);
    res.writeHead(code || 200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" });
    res.end(body);
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    const p = url.pathname;
    if (p === "/" || p === "/index.html") return sendFile(res, path.join(o.root, o.page));
    // home-screen icon for phones and tablets ("Add to Home Screen")
    if (p === "/icon.png" || p === "/apple-touch-icon.png") return sendFile(res, path.join(o.root, "build", "icon.png"));
    // the Targets camera: its script, the tack estimate and the boat detector (vendor/, fetched by scripts/fetch-vendor.js)
    if (p === "/targets.js") return sendFile(res, path.join(o.root, "targets.js"));
    if (p === "/voice.js") return sendFile(res, path.join(o.root, "voice.js"));
    if (p === "/marksimport.js") return sendFile(res, path.join(o.root, "marksimport.js"));
    if (p === "/polarlearn.js") return sendFile(res, path.join(o.root, "polarlearn.js"));
    if (p === "/speedcal.js") return sendFile(res, path.join(o.root, "speedcal.js"));
    if (p === "/racedocs.js") return sendFile(res, path.join(o.root, "racedocs.js"));
    if (p === "/llm.js") return sendFile(res, path.join(o.root, "llm.js"));
    if (p === "/grib.js") return sendFile(res, path.join(o.root, "grib.js"));
    if (p === "/routing.js") return sendFile(res, path.join(o.root, "routing.js"));
    if (p === "/docfinder.js") return sendFile(res, path.join(o.root, "docfinder.js"));
    if (p === "/calib.js") return sendFile(res, path.join(o.root, "calib.js"));
    // the tactician's own voice (scripts/voicepack-gen.py): the player and its clips, when they are on this computer
    if (p === "/voicepack.js") return sendFile(res, path.join(o.root, "voicepack.js"));
    if (p === "/coast-liguria.js") return sendFile(res, path.join(o.root, "coast-liguria.js"));
    if (p === "/wx.js") return sendFile(res, path.join(o.root, "wx.js"));
    if (p === "/chat.js") return sendFile(res, path.join(o.root, "chat.js"));
    if (p === "/calroutine.js") return sendFile(res, path.join(o.root, "calroutine.js"));
    if (p === "/depth-liguria.js") return sendFile(res, path.join(o.root, "depth-liguria.js"));
    if (p === "/hazards-liguria.js") return sendFile(res, path.join(o.root, "hazards-liguria.js"));
    if (p.startsWith("/voicepack/")) {
      const f = path.normalize(path.join(o.root, p));
      if (!f.startsWith(path.join(o.root, "voicepack") + path.sep)) return json(res, { ok: false, error: "not found" }, 404);
      return sendFile(res, f);
    }
    if (p === "/target-tack.js") return sendFile(res, path.join(o.root, "scripts", "target-tack.js"));
    if (p.startsWith("/vendor/")) {
      const f = path.normalize(path.join(o.root, p));
      if (!f.startsWith(path.join(o.root, "vendor") + path.sep)) return json(res, { ok: false, error: "not found" }, 404);
      if (/\.mp4$/i.test(f)) return sendRange(req, res, f);       // test videos for Targets (?tgsrc=): seekable
      return sendFile(res, f);
    }
    if (p.startsWith("/fonts/")) {
      const f = path.normalize(path.join(o.root, p));
      if (!f.startsWith(path.join(o.root, "fonts"))) return json(res, { ok: false, error: "not found" }, 404);
      return sendFile(res, f);
    }
    if (p === "/connect") {
      const proto = (url.searchParams.get("proto") || "tcp").toLowerCase();
      const host = (url.searchParams.get("host") || "").trim();
      const port = parseInt(url.searchParams.get("port") || "0", 10);
      if (proto !== "tcp" && proto !== "udp") return json(res, { ok: false, error: "protocol must be tcp or udp" });
      if (!(port > 0 && port < 65536)) return json(res, { ok: false, error: "port must be between 1 and 65535" });
      if (proto === "tcp" && !host) return json(res, { ok: false, error: "TCP needs the IP address of the source" });
      // another screen asking for the source already running (the phone opening the dash): keep it, no restart
      const cur = source.status.source;
      if (cur && cur.proto === proto && cur.host === host && cur.port === port && (source.status.connected || source.status.error === "connecting"))
        return json(res, { ok: true, same: true });
      source.configure(proto, host, port);
      return json(res, { ok: true });
    }
    if (p === "/disconnect") { source.stop(); source.status.connected = false; source.status.error = "stopped"; return json(res, { ok: true }); }
    // "Find": looks for the instrument data on the network (scan.js); the page asks for the state while it runs
    if (p === "/scan" && req.method === "POST") return json(res, scan.start());
    if (p === "/scan/stop") { scan.stop(); return json(res, scan.state()); }
    if (p === "/scan") return json(res, scan.state());
    if (p === "/status") return json(res, source.status);
    if (p === "/race/save" && req.method === "POST") return saveRace(req, res);
    if (p === "/claude" && req.method === "POST") return postClaude(req, res);
    if (p === "/shared" && req.method === "GET") {
      const v = Number(url.searchParams.get("v") || -1);
      return json(res, v === shared.ver ? { ver: shared.ver, same: true } : shared);
    }
    if (p === "/shared" && req.method === "POST") return postShared(req, res);
    // targets seen by a camera (the phone, a fixed camera): their last relative fix, passed on to every screen
    if (p === "/targets" && req.method === "POST") return postTargets(req, res);
    if (p === "/targets" && req.method === "GET") return json(res, lastTargets || { targets: [] });
    if (p === "/race/reveal") {
      fs.mkdirSync(o.raceDir, { recursive: true });
      if (o.reveal) o.reveal(o.raceDir);
      return json(res, { ok: true, dir: o.raceDir });
    }
    if (p === "/info") return json(res, { app: "MaxRace", port: server.address().port, addresses: lanAddresses() });
    if (p === "/stream") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*", Connection: "keep-alive" });
      res.write(`event: status\ndata: ${JSON.stringify(source.status)}\n\n`);
      if (lastTargets) res.write(`event: targets\ndata: ${JSON.stringify(lastTargets)}\n\n`);
      source.clients.add(res);
      const ka = setInterval(() => { try { res.write(": keep-alive\n\n"); } catch (e) {} }, 15000);
      req.on("close", () => { clearInterval(ka); source.clients.delete(res); });
      return;
    }
    json(res, { ok: false, error: "not found" }, 404);
  });

  // a finished race (from this window or a tablet on the boat network) (CSV, GPX, report HTML) goes into its own folder under raceDir, plus a PDF of the report
  // Claude for the page, on this computer only: the Messages API call is made here with the credentials of this Mac
  // (an `ant auth login` profile or ANTHROPIC_API_KEY), so no key sits in the page. The page sends the request body
  // (model, system, tools, messages...) and gets the response; the page runs the tool loop. Refused from other machines.
  let claude = null;
  function postClaude(req, res) {
    const ra = req.socket.remoteAddress || "";
    if (!/^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test(ra)) { res.writeHead(403); return res.end("Claude through this computer is for this computer only"); }
    let body = "", size = 0;
    req.on("data", (c) => { size += c.length; if (size > 20e6) { req.destroy(); return; } body += c; });
    req.on("end", async () => {
      const send = (code, obj) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
      if (process.env.MAXRACE_LLM !== "api") {           // development: through the user's Claude Code, no API credit
        let b; try { b = JSON.parse(body); } catch (e) { return send(400, { error: { type: "bad_request", message: "bad JSON" } }); }
        return viaClaudeCode(b).then((m) => send(200, m), (e) => send(e.status || 502, { error: { type: e.type || "claude_code", message: String(e.message || e) } }));
      }
      try {
        const Anthropic = require("@anthropic-ai/sdk");
        if (!claude) claude = new Anthropic();
        const b = JSON.parse(body), betas = [];
        if (b.fallbacks) betas.push("server-side-fallback-2026-07-01");
        delete b.stream;
        const msg = await claude.beta.messages.stream(Object.assign({}, b, betas.length ? { betas } : {})).finalMessage();
        send(200, msg);
      } catch (e) {
        const Anthropic = require("@anthropic-ai/sdk");
        if (e instanceof Anthropic.CredentialsError) return send(401, { error: { type: "credentials", message: "No Claude credentials on this computer: run `ant auth login` (or set ANTHROPIC_API_KEY)." } });
        if (e instanceof Anthropic.APIError && e.status) return send(e.status, { error: { type: (e.error && e.error.error && e.error.error.type) || "api_error", message: e.message } });
        send(502, { error: { type: "network", message: String((e && e.message) || e) } });
      }
    });
  }
  // ---- development bridge: Claude Code (claude -p) on this Mac, the user's own subscription, no API credit ----
  // The page sends a Messages API request (system, tools, messages); this turns it into one prompt, asks Claude Code for a
  // structured answer {text, tool_calls} and returns it shaped like a Messages API response, so the page's tool loop
  // (llm.js) runs as with the API. Web search and fetch are Claude Code's own WebSearch/WebFetch. Set MAXRACE_LLM=api to
  // use the API instead (when the product is ready). The CLI: MAXRACE_CLAUDE, else `claude` on the PATH, else the newest
  // one the Claude desktop app installed.
  function claudeBin() {
    if (process.env.MAXRACE_CLAUDE) return process.env.MAXRACE_CLAUDE;
    for (const d of (process.env.PATH || "").split(path.delimiter).concat([path.join(os.homedir(), ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin"])) {
      const f = path.join(d, "claude"); if (d && fs.existsSync(f)) return f;
    }
    const base = path.join(os.homedir(), "Library/Application Support/Claude/claude-code"), found = [];
    try {
      for (const v of fs.readdirSync(base)) for (const h of fs.readdirSync(path.join(base, v))) {
        const f = path.join(base, v, h, "claude.app/Contents/MacOS/claude");
        if (fs.existsSync(f)) found.push({ f, t: fs.statSync(f).mtimeMs });
      }
    } catch (e) {}
    found.sort((x, y) => y.t - x.t);
    return found.length ? found[0].f : null;
  }
  function blocksText(c) {
    if (typeof c === "string") return c;
    return (c || []).map((x) => {
      if (x.type === "text") return x.text;
      if (x.type === "tool_use") return "[chiamo lo strumento " + x.name + " id=" + x.id + " con " + JSON.stringify(x.input) + "]";
      if (x.type === "tool_result") return "[risultato di id=" + x.tool_use_id + (x.is_error ? " (errore)" : "") + "]: " + (typeof x.content === "string" ? x.content : blocksText(x.content));
      return "";
    }).filter(Boolean).join("\n");
  }
  function viaClaudeCode(b) {
    const bin = claudeBin();
    if (!bin) return Promise.reject(Object.assign(new Error("Claude Code not found on this Mac (set MAXRACE_CLAUDE to its path)"), { status: 503, type: "claude_code_missing" }));
    const sys = typeof b.system === "string" ? b.system : blocksText(b.system);
    const tools = (b.tools || []).filter((t) => t.input_schema), web = (b.tools || []).some((t) => /^web_(search|fetch)/.test(t.type || ""));
    const names = tools.map((t) => t.name);
    const schema = { type: "object", additionalProperties: false, required: ["text", "tool_calls"], properties: {
      text: { type: "string", description: "what you say to the user now (empty if you only call tools)" },
      tool_calls: { type: "array", items: { type: "object", additionalProperties: false, required: ["name", "input"], properties: { name: names.length ? { type: "string", enum: names } : { type: "string" }, input: { type: "object" } } } } } };
    const system = sys + "\n\n# Strumenti dell'app\nPuoi chiamare questi strumenti dell'app MaxRace: li esegue l'app e ti rimanda i risultati nel turno dopo. " +
      "Per chiamarli mettili in tool_calls (nome e input secondo lo schema); se chiami strumenti, text può restare vuoto o dire cosa stai facendo. " +
      "Quando hai finito rispondi con text e tool_calls vuoto." + (web ? " Per cercare sul web usa i tuoi strumenti WebSearch e WebFetch." : "") + "\n\n" +
      tools.map((t) => "## " + t.name + "\n" + (t.description || "") + "\ninput: " + JSON.stringify(t.input_schema)).join("\n\n");
    const prompt = "Conversazione finora (l'ultimo messaggio è quello a cui rispondi):\n\n" +
      (b.messages || []).map((m) => (m.role === "user" ? "UTENTE / APP" : "TU (NavigatorAI)") + ":\n" + blocksText(m.content)).join("\n\n");
    const model = /haiku/.test(b.model || "") ? "haiku" : /sonnet/.test(b.model || "") ? "sonnet" : "opus";
    const effort = (b.output_config && b.output_config.effort) || b.effort;
    const args = ["-p", "--output-format", "json", "--json-schema", JSON.stringify(schema), "--system-prompt", system, "--model", model,
      "--no-session-persistence", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}', "--setting-sources", "user",
      "--tools", web ? "WebSearch,WebFetch" : ""];
    if (web) args.push("--allowedTools", "WebSearch", "WebFetch");
    if (effort) args.push("--effort", effort);
    const env = Object.assign({}, process.env); delete env.ANTHROPIC_API_KEY; delete env.ANTHROPIC_AUTH_TOKEN;   // never the API credit
    const cwd = path.join(os.tmpdir(), "maxrace-claude"); fs.mkdirSync(cwd, { recursive: true });
    return new Promise((resolve, reject) => {
      const cp = require("child_process").spawn(bin, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
      let out = "", errs = "";
      const kill = setTimeout(() => cp.kill(), 300000);
      cp.stdout.on("data", (d) => (out += d)); cp.stderr.on("data", (d) => (errs += d));
      cp.on("error", (e) => { clearTimeout(kill); reject(e); });
      cp.on("close", (code) => {
        clearTimeout(kill);
        let r; try { r = JSON.parse(out); } catch (e) { return reject(Object.assign(new Error("Claude Code: " + (errs || out || "exit " + code).trim().slice(0, 400)), { status: 502 })); }
        if (r.is_error) {
          const m = String(r.result || r.subtype || "error");
          return reject(Object.assign(new Error("Claude Code: " + m.slice(0, 400)), /log ?in|auth|credential/i.test(m) ? { status: 401, type: "credentials" } : { status: 502 }));
        }
        let a = r.structured_output;
        if (!a) { try { a = JSON.parse(String(r.result).replace(/^```(json)?|```$/g, "").trim()); } catch (e) { a = { text: String(r.result || ""), tool_calls: [] }; } }
        const calls = (a.tool_calls || []).filter((c) => names.includes(c.name));
        const content = [];
        if (a.text) content.push({ type: "text", text: a.text });
        calls.forEach((c, i) => content.push({ type: "tool_use", id: "toolu_cc" + Date.now().toString(36) + i, name: c.name, input: c.input || {} }));
        resolve({ id: "cc_" + (r.session_id || Date.now()), type: "message", role: "assistant", model: "claude-code/" + model, content,
          stop_reason: calls.length ? "tool_use" : "end_turn", usage: { input_tokens: 0, output_tokens: 0 }, via: "claude-code", cost_usd_equivalent: r.total_cost_usd });
      });
      cp.stdin.end(prompt);
    });
  }
  function saveRace(req, res) {
    let body = "", size = 0;
    req.on("data", (c) => { size += c.length; if (size > 30e6) { req.destroy(); return; } body += c; });
    req.on("end", async () => {
      try {
        const j = JSON.parse(body);
        const clean = (n) => String(n || "").replace(/[\\/:*?"<>|\x00-\x1f]+/g, "").replace(/^\.+/, "").trim().slice(0, 120);
        const folder = clean(j.folder) || "race";
        const dir = path.join(o.raceDir, folder);
        fs.mkdirSync(dir, { recursive: true });
        for (const [name, text] of Object.entries(j.files || {})) {
          const n = clean(name);
          if (n) fs.writeFileSync(path.join(dir, n), String(text), "utf8");
        }
        let pdf = false;
        for (const one of [].concat(j.pdf || [])) {      // one report or several (1 SD-trimmed and all points)
          const src = clean(one);
          if (!o.makePdf || !src || !fs.existsSync(path.join(dir, src))) continue;
          try { await o.makePdf(path.join(dir, src), path.join(dir, src.replace(/\.html?$/i, "") + ".pdf")); pdf = true; }
          catch (e) { o.log("PDF failed: " + e.message); }
        }
        o.log(`race saved in ${dir}`);
        json(res, { ok: true, dir, pdf });
      } catch (e) {
        json(res, { ok: false, error: e.message });
      }
    });
  }

  // each screen sends its whole view; profiles merge by id (newest edit wins, deletions win over older edits),
  // the course, the start line and the boat in use go by their own time stamps
  function mergeShared(a, b) {
    const out = Object.assign({}, a);
    const del = Object.assign({}, a.profdel || {});
    for (const [id, t] of Object.entries(b.profdel || {})) del[id] = Math.max(del[id] || 0, t);
    if (a.profiles || b.profiles) {
      const map = new Map();
      for (const pr of [...(a.profiles || []), ...(b.profiles || [])]) {
        if (!pr || !pr.id) continue;
        const cur = map.get(pr.id);
        if (!cur || (pr.t || 0) > (cur.t || 0)) map.set(pr.id, pr);
      }
      const hasReal = [...map.values()].some((pr) => !pr.auto);
      out.profiles = [...map.values()].filter((pr) => !(del[pr.id] >= (pr.t || 0)) && !(hasReal && pr.auto));
      out.profdel = del;
    }
    for (const [k, tk] of [["course", "courseT"], ["line", "lineT"], ["active", "activeT"]]) {
      if (b[tk] !== undefined && (b[tk] || 0) >= (a[tk] || 0)) { out[k] = b[k]; out[tk] = b[tk]; }
    }
    return out;
  }
  // {targets: [{id, brg, dist, t, lead?, src?}], own?: {lat, lon}}: brg true degrees and dist metres from our boat,
  // t the time of the fix (ms). Kept and sent to every screen on the stream as event "targets".
  let lastTargets = null;
  function postTargets(req, res) {
    let body = "", size = 0;
    req.on("data", (c) => { size += c.length; if (size > 1e6) { req.destroy(); return; } body += c; });
    req.on("end", () => {
      try {
        const j = JSON.parse(body);
        if (!Array.isArray(j.targets)) throw new Error("targets must be a list");
        lastTargets = { targets: j.targets.slice(0, 200), own: j.own || null, received: Date.now() };
        const msg = `event: targets\ndata: ${JSON.stringify(lastTargets)}\n\n`;
        for (const c of source.clients) { try { c.write(msg); } catch (e) {} }
        json(res, { ok: true, n: lastTargets.targets.length });
      } catch (e) { json(res, { ok: false, error: e.message }); }
    });
  }
  function postShared(req, res) {
    let body = "", size = 0;
    req.on("data", (c) => { size += c.length; if (size > 20e6) { req.destroy(); return; } body += c; });
    req.on("end", () => {
      try {
        const j = JSON.parse(body);
        shared = { ver: Date.now(), data: mergeShared(shared.data || {}, j.data || {}) };
        persist();
        json(res, shared);
      } catch (e) { json(res, { ok: false, error: e.message }); }
    });
  }

  // a video the page can seek in (Range requests, 206), for the Targets test videos
  function sendRange(req, res, file) {
    fs.stat(file, (err, st) => {
      if (err) return json(res, { ok: false, error: "not found" }, 404);
      const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || "");
      const head = { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream", "Accept-Ranges": "bytes", "Cache-Control": "no-store" };
      if (!m) { res.writeHead(200, Object.assign(head, { "Content-Length": st.size })); return fs.createReadStream(file).pipe(res); }
      const a = m[1] ? +m[1] : 0, b = m[2] ? Math.min(+m[2], st.size - 1) : st.size - 1;
      if (a > b || a >= st.size) { res.writeHead(416, { "Content-Range": "bytes */" + st.size }); return res.end(); }
      res.writeHead(206, Object.assign(head, { "Content-Range": "bytes " + a + "-" + b + "/" + st.size, "Content-Length": b - a + 1 }));
      fs.createReadStream(file, { start: a, end: b }).pipe(res);
    });
  }
  function sendFile(res, file) {
    fs.readFile(file, (err, data) => {
      if (err) return json(res, { ok: false, error: "not found" }, 404);
      res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-store" });
      res.end(data);
    });
  }

  // try the preferred port first, so the page keeps the same address (and its saved settings)
  return new Promise((resolve, reject) => {
    let port = o.port, tries = 0;
    server.on("error", (e) => {
      if (e.code === "EADDRINUSE" && tries < 20) { tries++; port++; server.listen(port, o.host); }
      else reject(e);
    });
    server.listen(port, o.host, () => resolve({ server, source, port: server.address().port, addresses: lanAddresses() }));
  });
}

module.exports = { startServer, lanAddresses };

if (require.main === module) {
  const args = process.argv.slice(2);
  const get = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
  startServer({ port: parseInt(get("--port") || "8765", 10) }).then(({ source, port, addresses }) => {
    console.log("MaxRace server running. Open the dashboard on the boat network at:");
    for (const a of addresses) console.log(`    http://${a}:${port}`);
    console.log(`    http://localhost:${port}   (on this computer)`);
    const src = get("--source");
    if (src) {
      const [proto, host, port2] = src.split(":");
      source.configure(proto.toLowerCase(), host, parseInt(port2, 10));
    }
  }).catch((e) => { console.error(e.message); process.exit(1); });
}
