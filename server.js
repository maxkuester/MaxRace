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
    // NavigatorAI's documents (briefings) as PDF; the desktop app passes its share menu and a way to open a file
    docDir: path.join(os.homedir(), "Documents", "MaxRace", "Briefings"), share: null, openFile: null,
    // speech to text on this computer (the desktop app's mr-listen helper); without it the page says it cannot listen
    listenBin: null,
    // the PDF reader (PDFKit text, OCR for scans) for NavigatorAI's read_document; the desktop app passes its copy
    pdftextBin: path.join(__dirname, "build", "mac", "mr-pdftext"),
    // chart packs (coast, land, depth, hazards) built for race areas, kept here
    chartDir: path.join(os.homedir(), "Documents", "MaxRace", "Charts"),
    // NavigatorAI's log: every conversation turn and every wish (what users asked and it could not do), JSON lines per month
    navDir: path.join(os.homedir(), "Documents", "MaxRace", "NavigatorAI"),
    // boats, course and start line shared by every screen that opens this program (PC, phones, tablets)
    sharedFile: path.join(os.homedir(), "Documents", "MaxRace", "shared.json") }, opts || {});
  let shared = { ver: 0, data: {} };
  // the pairing code: phones on the boat network may use NavigatorAI through this computer only with it
  // (a marina Wi-Fi is shared with strangers). Six digits, made once, kept next to the shared file.
  const pairFile = path.join(path.dirname(o.sharedFile), "pair.json");
  let pairCode = "";
  try { pairCode = JSON.parse(fs.readFileSync(pairFile, "utf8")).code || ""; } catch (e) {}
  if (!/^\d{6}$/.test(pairCode)) { pairCode = String(require("crypto").randomInt(0, 1e6)).padStart(6, "0"); try { fs.mkdirSync(path.dirname(pairFile), { recursive: true }); fs.writeFileSync(pairFile, JSON.stringify({ code: pairCode })); } catch (e) {} }
  const isLocal = (ra) => /^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test(ra || "");
  const isLan = (ra) => /^(::ffff:)?(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(ra || "") || /^f[cd]|^fe80:/i.test(ra || "");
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
    // the phone app (another origin) asks before posting to /claude with the pairing code
    if (req.method === "OPTIONS") { res.writeHead(204, { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST, GET", "Access-Control-Allow-Headers": "content-type, x-maxrace-code", "Access-Control-Max-Age": "600" }); return res.end(); }
    if (p === "/pair" && isLocal(req.socket.remoteAddress)) return json(res, { code: pairCode, addresses: lanAddresses().map((a) => "http://" + a + ":" + o.port) });
    if (p === "/pair/check") return json(res, { ok: isLocal(req.socket.remoteAddress) || req.headers["x-maxrace-code"] === pairCode, claude: process.env.MAXRACE_LLM === "api" ? "api" : "claude-code" });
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
    if (p === "/brief.js") return sendFile(res, path.join(o.root, "brief.js"));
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
    if (p.startsWith("/stt")) return stt(p, req, res);
    if (p === "/navlog" && req.method === "POST") return navLog(req, res);
    if (p === "/read-doc" && req.method === "POST") return readDoc(req, res);
    if (p === "/chart" && req.method === "POST") return chartPack(req, res);
    if (p === "/webcams" && req.method === "POST") return webcams(req, res);
    if (p === "/orc/match" && req.method === "POST") return orcMatch(req, res);
    if (p === "/chartpack.js") return sendFile(res, path.join(o.root, "chartpack.js"));
    if ((p === "/doc-pdf" || p === "/share" || p === "/open-file") && req.method === "POST") return postDoc(p, req, res);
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
    // this computer, or a phone/tablet on the boat network that knows the pairing code
    if (!isLocal(ra) && !(isLan(ra) && req.headers["x-maxrace-code"] === pairCode)) { res.writeHead(403, { "Access-Control-Allow-Origin": "*" }); return res.end("NavigatorAI through this computer: pairing code needed (MaxRace on the Mac › Help › Open on a tablet or phone)"); }
    let body = "", size = 0;
    req.on("data", (c) => { size += c.length; if (size > 20e6) { req.destroy(); return; } body += c; });
    req.on("end", async () => {
      const send = (code, obj) => { res.writeHead(code, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }); res.end(JSON.stringify(obj)); };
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
  // NavigatorAI's documents, on this computer only: /doc-pdf {name, html} prints the PDF into docDir and answers {file};
  // /share {file} opens the system share menu on it (Mail, Messages, WhatsApp, AirDrop), /open-file {file} opens it.
  // Only files inside docDir are shared or opened.
  function postDoc(p, req, res) {
    const ra = req.socket.remoteAddress || "";
    if (!/^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test(ra)) { res.writeHead(403); return res.end("this computer only"); }
    let body = "", size = 0;
    req.on("data", (c) => { size += c.length; if (size > 30e6) { req.destroy(); return; } body += c; });
    req.on("end", async () => {
      try {
        const j = JSON.parse(body), dir = path.resolve(o.docDir);
        if (p === "/doc-pdf") {
          if (!o.makePdf) return json(res, { ok: false, error: "no PDF printer here" }, 501);
          const name = String(j.name || "Briefing").replace(/[\\/:*?"<>|\x00-\x1f]+/g, "").replace(/^\.+/, "").trim().slice(0, 100) || "Briefing";
          fs.mkdirSync(dir, { recursive: true });
          const h = path.join(dir, name + ".html"), f = path.join(dir, name + ".pdf");
          fs.writeFileSync(h, String(j.html || ""), "utf8");
          await o.makePdf(h, f);
          return json(res, { ok: true, file: f });
        }
        const f = path.resolve(String(j.file || ""));
        if (!f.startsWith(dir + path.sep) || !fs.existsSync(f)) return json(res, { ok: false, error: "not a MaxRace document" }, 400);
        const fn = p === "/share" ? o.share : o.openFile;
        if (!fn) return json(res, { ok: false, error: "not available here" }, 501);
        await fn(f);
        json(res, { ok: true });
      } catch (e) { json(res, { ok: false, error: String(e.message || e) }, 500); }
    });
  }
  // NavigatorAI's log: POST /navlog {kind: "turn"|"wish", ...} from this computer or a paired phone; appended to
  // <navDir>/turns-YYYY-MM.jsonl or wishes-YYYY-MM.jsonl. What works and what users miss: the list of what to build next.
  function navLog(req, res) {
    const ra = req.socket.remoteAddress || "";
    if (!isLocal(ra) && !(isLan(ra) && req.headers["x-maxrace-code"] === pairCode)) { res.writeHead(403, { "Access-Control-Allow-Origin": "*" }); return res.end("pairing code needed"); }
    let body = "", size = 0;
    req.on("data", (c) => { size += c.length; if (size > 2e6) { req.destroy(); return; } body += c; });
    req.on("end", () => {
      try {
        const j = JSON.parse(body), kind = j.kind === "wish" ? "wish" : "turn";
        j.from = isLocal(ra) ? "mac" : "phone " + ra.replace(/^::ffff:/, "");
        fs.mkdirSync(o.navDir, { recursive: true });
        fs.appendFileSync(path.join(o.navDir, (kind === "wish" ? "wishes" : "turns") + "-" + new Date().toISOString().slice(0, 7) + ".jsonl"), JSON.stringify(j) + "\n");
        json(res, { ok: true });
      } catch (e) { json(res, { ok: false, error: String(e.message || e) }, 400); }
    });
  }
  // A chart pack for a box (chartpack.js): built from OpenStreetMap, EMODnet/ETOPO and OpenSeaMap the first time,
  // then served from chartDir (rebuilt after 90 days). POST /chart {box: {s, w, n, e}, fresh}; this computer or a paired phone.
  const chartBusy = {};
  function chartPack(req, res) {
    const ra = req.socket.remoteAddress || "";
    if (!isLocal(ra) && !(isLan(ra) && req.headers["x-maxrace-code"] === pairCode)) { res.writeHead(403, { "Access-Control-Allow-Origin": "*" }); return res.end("pairing code needed"); }
    let body = "";
    req.on("data", (c) => { body += c; if (body.length > 1e4) req.destroy(); });
    req.on("end", async () => {
      try {
        const j = JSON.parse(body), b = j.box || {}, r2 = (v) => Math.round(v * 100) / 100;
        const box = { s: r2(b.s), w: r2(b.w), n: r2(b.n), e: r2(b.e) };
        if (![box.s, box.w, box.n, box.e].every(Number.isFinite) || box.n <= box.s || box.e <= box.w || box.n - box.s > 1.2 || box.e - box.w > 1.6) return json(res, { ok: false, error: "area non valida (al massimo circa 1° per lato)" }, 400);
        const id = [box.s, box.w, box.n, box.e].map((v) => v.toFixed(2)).join("_"), f = path.join(o.chartDir, id + ".json");
        if (!j.fresh && fs.existsSync(f) && Date.now() - fs.statSync(f).mtimeMs < 90 * 86400000) { res.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }); return fs.createReadStream(f).pipe(res); }
        if (!chartBusy[id]) chartBusy[id] = require("./chartpack").build(box, { id, log: (m) => o.log("chart " + id + ": " + m) }).finally(() => { delete chartBusy[id]; });
        const pack = await chartBusy[id];
        fs.mkdirSync(o.chartDir, { recursive: true }); fs.writeFileSync(f, JSON.stringify(pack));
        json(res, pack);
      } catch (e) { json(res, { ok: false, error: String(e.message || e) }, 502); }
    });
  }
  // ORC certificates: the public ORC database (data.orc.org, valid certificates per country, with the ratings and the
  // allowance tables), kept in <chartDir>/../ORC/<country>.json and refreshed once a day. POST /orc/match
  // {country, boats: [{name, sail_no}]} -> {boats: [{name, sail_no, cert: {...} | null, candidates}]}
  const orcCache = {};
  async function orcCountry(cc) {
    cc = String(cc || "ITA").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3) || "ITA";
    const dir = path.join(path.dirname(o.chartDir), "ORC"), f = path.join(dir, cc + ".json");
    if (orcCache[cc] && Date.now() - orcCache[cc].t < 86400000) return orcCache[cc].rms;
    let txt = null;
    if (fs.existsSync(f) && Date.now() - fs.statSync(f).mtimeMs < 86400000) txt = fs.readFileSync(f, "utf8");
    else {
      const r = await fetch("https://data.orc.org/public/WPub.dll?action=DownRMS&CountryId=" + cc + "&ext=json", { headers: { "User-Agent": "MaxRace/1.0 (sailing race tool)" }, signal: AbortSignal.timeout(120000) });
      if (!r.ok) { if (fs.existsSync(f)) txt = fs.readFileSync(f, "utf8"); else throw new Error("ORC " + cc + " HTTP " + r.status); }
      else { txt = await r.text(); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(f, txt); }
    }
    const rms = (JSON.parse(txt.replace(/^\uFEFF/, "")).rms || []);
    orcCache[cc] = { t: Date.now(), rms }; return rms;
  }
  const normSail = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const sailDigits = (s) => (String(s || "").match(/\d+/g) || []).join("");
  const normName = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  function orcSummary(c) {
    const pick = ["CertNo", "RefNo", "SailNo", "YachtName", "Class", "C_Type", "Family", "Division", "IssueDate", "LOA", "CDL", "GPH", "APHD", "APHT", "OSN",
      "TND_Inshore_Low", "TN_Inshore_Low", "TND_Inshore_Medium", "TN_Inshore_Medium", "TND_Inshore_High", "TN_Inshore_High",
      "TND_Offshore_Low", "TN_Offshore_Low", "TND_Offshore_Medium", "TN_Offshore_Medium", "TND_Offshore_High", "TN_Offshore_High", "Allowances"];
    const out = {}; pick.forEach((k) => { if (c[k] != null) out[k] = c[k]; }); return out;
  }
  function orcMatch(req, res) {
    const ra = req.socket.remoteAddress || "";
    if (!isLocal(ra) && !(isLan(ra) && req.headers["x-maxrace-code"] === pairCode)) { res.writeHead(403, { "Access-Control-Allow-Origin": "*" }); return res.end("pairing code needed"); }
    let body = "";
    req.on("data", (c) => { body += c; if (body.length > 2e5) req.destroy(); });
    req.on("end", async () => {
      try {
        const j = JSON.parse(body), boats = (j.boats || []).slice(0, 300), dflt = String(j.country || "ITA").toUpperCase();
        // the countries to look in: the sail number prefix of each boat, else the event's country
        const ccOf = (b) => { const m = String(b.sail_no || "").toUpperCase().match(/^([A-Z]{3})/); return m ? m[1] : dflt; };
        const ccs = [...new Set(boats.map(ccOf))], db = {};
        for (const cc of ccs) { try { db[cc] = await orcCountry(cc); } catch (e) { db[cc] = []; o.log("ORC " + cc + ": " + e.message); } }
        const out = boats.map((b) => {
          const list = db[ccOf(b)] || [], ns = normSail(b.sail_no), sd = sailDigits(b.sail_no), nn = normName(b.name);
          let hits = list.filter((c) => ns && normSail(c.SailNo) === ns);
          if (!hits.length && sd) hits = list.filter((c) => sailDigits(c.SailNo) === sd && (!nn || normName(c.YachtName) === nn));
          if (!hits.length && nn) hits = list.filter((c) => normName(c.YachtName) === nn);
          // sail digits alone only with the same nation and at least 3 digits (never "ITA 1" -> "NZL-1")
          if (!hits.length && sd.length >= 3) hits = list.filter((c) => sailDigits(c.SailNo) === sd && normSail(c.SailNo).slice(0, 3) === ccOf(b));
          // more than one (club and international, or two boats): prefer the name, then the newest
          hits.sort((a, c) => (normName(c.YachtName) === nn) - (normName(a.YachtName) === nn) || String(c.IssueDate).localeCompare(String(a.IssueDate)));
          return { name: b.name, sail_no: b.sail_no, country: ccOf(b), cert: hits[0] ? orcSummary(hits[0]) : null,
            candidates: hits.slice(1, 4).map((c) => ({ YachtName: c.YachtName, SailNo: c.SailNo, C_Type: c.C_Type, IssueDate: c.IssueDate, GPH: c.GPH })) };
        });
        json(res, { ok: true, boats: out, source: "ORC database (data.orc.org), valid certificates" });
      } catch (e) { json(res, { ok: false, error: String(e.message || e) }, 502); }
    });
  }
  // Webcams near a point from Windy Webcams (api.windy.com, the user's own free key, sent by the page and not kept here).
  // POST /webcams {lat, lon, radius_km, key} -> {webcams: [{id, name, lat, lon, image, player, page, updated}]}
  function webcams(req, res) {
    const ra = req.socket.remoteAddress || "";
    if (!isLocal(ra) && !(isLan(ra) && req.headers["x-maxrace-code"] === pairCode)) { res.writeHead(403, { "Access-Control-Allow-Origin": "*" }); return res.end("pairing code needed"); }
    let body = "";
    req.on("data", (c) => { body += c; if (body.length > 1e4) req.destroy(); });
    req.on("end", async () => {
      try {
        const j = JSON.parse(body), r = Math.max(1, Math.min(250, j.radius_km | 0 || 30));
        if (!j.key || !Number.isFinite(+j.lat) || !Number.isFinite(+j.lon)) return json(res, { ok: false, error: "serve la chiave Windy e un punto" }, 400);
        const u = "https://api.windy.com/webcams/api/v3/webcams?nearby=" + (+j.lat).toFixed(4) + "," + (+j.lon).toFixed(4) + "," + r + "&limit=50&include=images,location,player,urls";
        const w = await fetch(u, { headers: { "x-windy-api-key": String(j.key) }, signal: AbortSignal.timeout(30000) });
        if (!w.ok) return json(res, { ok: false, error: "Windy HTTP " + w.status + (w.status === 401 || w.status === 403 ? " (chiave non valida?)" : "") }, 502);
        const d = await w.json();
        json(res, { ok: true, webcams: (d.webcams || []).map((c) => ({ id: c.webcamId, name: c.title, lat: c.location && c.location.latitude, lon: c.location && c.location.longitude,
          image: c.images && c.images.current && (c.images.current.preview || c.images.current.thumbnail), player: c.player && (c.player.day || c.player.live),
          page: c.urls && c.urls.detail, updated: c.lastUpdatedOn, src: "Windy" })).filter((c) => Number.isFinite(c.lat)) });
      } catch (e) { json(res, { ok: false, error: String(e.message || e) }, 502); }
    });
  }
  // NavigatorAI's read_document: POST /read-doc {url, from_page, to_page} from this computer or a paired phone.
  // Downloads the document here (no CORS, any site) and gives back its text: a PDF through mr-pdftext (PDFKit, OCR for
  // scanned pages), a web page as plain text. Pages are returned up to ~60k characters; ask for later pages with from_page.
  function readDoc(req, res) {
    const ra = req.socket.remoteAddress || "";
    if (!isLocal(ra) && !(isLan(ra) && req.headers["x-maxrace-code"] === pairCode)) { res.writeHead(403, { "Access-Control-Allow-Origin": "*" }); return res.end("pairing code needed"); }
    let body = "";
    req.on("data", (c) => { body += c; if (body.length > 1e5) req.destroy(); });
    req.on("end", async () => {
      const fail = (m, code) => json(res, { ok: false, error: m }, code || 200);
      try {
        const j = JSON.parse(body), u = new URL(String(j.url || ""));
        if (!/^https?:$/.test(u.protocol)) return fail("solo indirizzi http(s)");
        if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1)/.test(u.hostname)) return fail("indirizzo locale non permesso");
        const r = await fetch(u, { redirect: "follow", headers: { "User-Agent": "Mozilla/5.0 (Macintosh) MaxRace/1.0 race-documents", Accept: "application/pdf,text/html,*/*" }, signal: AbortSignal.timeout(45000) });
        if (!r.ok) return fail("il sito risponde HTTP " + r.status);
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length > 40e6) return fail("documento troppo grande");
        const from = Math.max(1, j.from_page | 0 || 1), to = Math.max(from, j.to_page | 0 || 9999);
        if (buf.slice(0, 5).toString() === "%PDF-") {
          if (!fs.existsSync(o.pdftextBin)) return fail("lettore PDF non disponibile su questo computer");
          const tmp = path.join(os.tmpdir(), "maxrace-doc-" + Date.now() + ".pdf"); fs.writeFileSync(tmp, buf);
          const outp = await new Promise((ok, ko) => require("child_process").execFile(o.pdftextBin, [tmp, "120"], { maxBuffer: 50e6, timeout: 120000 }, (e, so) => { fs.unlink(tmp, () => {}); e && !so ? ko(e) : ok(so); }));
          const d = JSON.parse(outp); if (d.error) return fail(d.error);
          let chars = 0, last = from - 1; const pages = [];
          for (let i = from; i <= Math.min(to, d.pages.length); i++) { const t = d.pages[i - 1].replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim(); if (chars + t.length > 60000 && pages.length) break; pages.push({ page: i, text: t }); chars += t.length; last = i; }
          return json(res, { ok: true, kind: "pdf", url: r.url, title: d.title || "", page_count: d.page_count, pages, ocr_pages: d.ocr, more_from_page: last < d.pages.length ? last + 1 : null });
        }
        const html = buf.toString("utf8");
        const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "";
        const links = [...html.matchAll(/<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)].map((m) => { try { return { text: m[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 120), url: new URL(m[1], r.url).href }; } catch (e) { return null; } })
          .filter((x) => x && /\.pdf($|\?)|document|notice|instruction|bando|istruzion|comunicat|avis|results|download/i.test(x.url + " " + x.text)).slice(0, 80);
        const text = html.replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, " ").replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim().slice(0, 40000);
        json(res, { ok: true, kind: "html", url: r.url, title: title.trim(), text, document_links: links });
      } catch (e) { fail("non riesco a leggere il documento: " + String(e.message || e)); }
    });
  }
  // Listening for NavigatorAI's voice mode in the desktop app: POST /stt/start runs the helper, GET /stt gives
  // {listening, partial, final, error} (the page asks a few times a second), POST /stt/stop ends it. This computer only.
  let sttP = null, sttS = { listening: false, partial: "", final: null, error: null, n: 0 };
  function stt(p, req, res) {
    const ra = req.socket.remoteAddress || "";
    if (!/^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test(ra)) { res.writeHead(403); return res.end("this computer only"); }
    if (p === "/stt" && req.method === "GET") return json(res, sttS);
    if (p === "/stt/stop") { if (sttP) sttP.kill(); return json(res, { ok: true }); }
    if (p !== "/stt/start") return json(res, { ok: false }, 404);
    const bin = o.listenBin;
    if (!bin || !fs.existsSync(bin)) return json(res, { ok: false, error: "no speech recognition on this computer" }, 501);
    if (sttP) { try { sttP.kill(); } catch (e) {} }
    const me = sttS = { listening: true, partial: "", final: null, error: null, n: sttS.n + 1 };
    const cp = sttP = require("child_process").spawn(bin, ["it-IT", "8"], { stdio: ["ignore", "pipe", "pipe"] });
    let buf = "";
    cp.stdout.on("data", (d) => {
      buf += d; let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        try { const j = JSON.parse(line); if (j.partial != null) me.partial = j.partial; if (j.final != null) me.final = j.final; if (j.error) me.error = j.error; } catch (e) {}
      }
    });
    cp.on("error", (e) => { me.error = String(e.message || e); me.listening = false; });
    cp.on("close", () => { me.listening = false; if (me.final == null && !me.error) me.final = me.partial; if (sttP === cp) sttP = null; });
    json(res, { ok: true, n: me.n });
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
    server.listen(port, o.host, () => resolve({ server, source, port: server.address().port, addresses: lanAddresses(), pairCode }));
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
