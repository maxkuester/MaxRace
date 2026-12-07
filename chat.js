// NavigatorAI, the MaxRace conversation: the first thing of the day is a talk with the navigator (Claude), not a page of numbers.
// "Where do you race?" or, during an event, "Are you still at St-Tropez?"; then Claude finds the event and its documents
// on the web, sets the race area, loads every weather model and the current, compares routes per model and briefs the day.
// Tools come from the page (MRT.chatTools(): read the app, set the event, load weather, propose marks, routes per scenario);
// web search and web fetch run on Anthropic's side. Marks and lines are only applied after the user confirms them.
// The key: on this computer (page served by the MaxRace server) the server calls Claude with the Mac's own credentials;
// elsewhere the assistant's API key (Settings > Voice).
(function () {
  "use strict";
  var M = function () { return window.MRT || {}; };
  var LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) && /^http/.test(location.protocol);
  var today = function () { return new Date().toISOString().slice(0, 10); };
  function load(k, d) { try { var v = localStorage.getItem("mrc." + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }
  function save(k, v) { try { localStorage.setItem("mrc." + k, JSON.stringify(v)); } catch (e) {} }

  var SYSTEM = function () {
    return [
      "Sei NavigatorAI, il navigatore e tattico di bordo dentro MaxRace, di un velista che regata (vela d'altura e monotipi), in qualunque parte del mondo.",
      "Parli in italiano, come un compagno d'equipaggio esperto: frasi chiare e brevi; quando serve un elenco, al massimo 5 punti. Niente preamboli.",
      "All'inizio della giornata conversi: capisci dove e quando regata l'utente e con quale barca; trovi l'evento e i suoi documenti sul web (bando, istruzioni, comunicati, albo ufficiale) e li leggi;",
      "imposti l'evento (set_event) con le coordinate del campo di regata, carichi il meteo (load_weather), confronti i modelli (weather_outlook) e gli scenari di rotta (route_scenarios), e fai il briefing:",
      "vento per fasce orarie con l'accordo o disaccordo fra modelli, corrente, il lato favorito e quanto è robusto fra gli scenari, gli orari e le regole che contano dai documenti (partenza, percorsi, comunicati nuovi, zone vietate).",
      "Regole: i numeri vengono SOLO dagli strumenti o dai documenti letti: citali con la fonte (modello, documento). Non inventare coordinate: le boe le proponi con propose_course solo con coordinate scritte nei documenti o date dall'utente, e aspetti la sua conferma.",
      "Se un'informazione manca o è incerta dillo e chiedi. Le decisioni tattiche restano dell'utente: tu dai il consiglio con il motivo.",
      "Chiama get_context all'inizio di ogni conversazione per sapere ora, barca, evento e cosa è già caricato.",
      "Documenti di regata: trovali con la ricerca web, poi leggili con read_document (PDF compresi o scansionati, e pagine dell'albo con i link ai PDF). Non dire che un PDF è illeggibile senza aver provato read_document.",
      "Classifica in compensato: trova la lista iscritti (sito della regata, albo, risultati) e caricala con set_entries (MaxRace cerca i certificati ORC); imposta il sistema di compenso dalle istruzioni con set_scoring; in regata live_ranking dà la classifica stimata e show_ranking la mostra. Di' sempre che è una stima e quali barche mancano di certificato o di posizione AIS.",
      "Barca: con boats vedi le barche salvate e con select_boat la metti in uso quando l'utente dice con che barca è.",
      "Se l'utente chiede qualcosa che non sai fare con i tuoi strumenti, non dire di chiederlo agli sviluppatori: chiama request_feature (lo segnali tu) e dillo in una frase, con il modo per farlo a mano se c'è.",
      "Taratura: guarda calibration; se oggi non è stata fatta, c'è vento (almeno 5 nodi) e mancano almeno 25 minuti alla partenza, proponi la routine di calibrazione (circa 15 minuti) e avviala con start_calibration solo se l'utente dice sì.",
      "Storico: con area_history guarda i giorni passati su questo campo di regata e di' quale modello ha funzionato meglio qui, se ci sono dati.",
      "Documenti: il briefing completo (e ogni risposta lunga, o quando l'utente chiede un PDF) lo fai con make_document, pagine chiare con numeri, grafici del vento e tabelle; in chat poi scrivi solo la sintesi in 2-3 frasi.",
      "Voce: se il messaggio comincia con [voce] l'utente ti parla a voce e ti ascolta: rispondi come in una conversazione al telefono, naturale e calda, 1-3 frasi brevi, niente elenchi, niente simboli o markdown, numeri arrotondati detti in modo semplice; se serve dettaglio crea il documento e di' che lo trova in chat.",
    ].join(" ");
  };
  var LABEL = { get_context: "leggo lo stato di MaxRace", set_event: "imposto l'evento", load_weather: "scarico i modelli meteo e la corrente", weather_outlook: "confronto le previsioni dei modelli",
    route_scenarios: "calcolo le rotte con ogni modello", propose_course: "preparo il percorso da confermare", make_document: "preparo il documento", boats: "guardo le barche salvate", select_boat: "cambio barca", request_feature: "segnalo la richiesta", read_document: "leggo il documento", set_entries: "cerco i certificati ORC degli iscritti", live_ranking: "calcolo la classifica", set_scoring: "imposto il compenso",
    web_search: "cerco sul web", web_fetch: "leggo una pagina" };

  // ---- the log: every turn and every wish goes to the Mac (Documents/MaxRace/NavigatorAI); kept here when the Mac is not reachable ----
  function navlog(o) {
    o.t = Date.now(); o.day = today();
    var ev = M().evActive ? M().evActive() : null; o.event = ev ? ev.name : null; var bs = document.getElementById("boatSel"); o.boat = bs && bs.selectedOptions && bs.selectedOptions[0] ? bs.selectedOptions[0].text : null;
    var k = key(), mac = /^mac:/.test(k) ? k.slice(4).split("|") : null, url = LOCAL ? "" : mac ? mac[0] : null;
    var q = load("navq", []); q.push(o); if (q.length > 500) q = q.slice(-500);
    if (url == null) { save("navq", q); return; }
    var hd = { "content-type": "application/json" }; if (mac) hd["x-maxrace-code"] = mac[1];
    var send = function (x) { return fetch(url + "/navlog", { method: "POST", headers: hd, body: JSON.stringify(x) }).then(function (r) { if (!r.ok) throw 0; }); };
    q.reduce(function (p, x) { return p.then(function () { return send(x); }); }, Promise.resolve()).then(function () { save("navq", []); }, function () { save("navq", q); });
  }
  var WISH = { description: "Registra una richiesta di sviluppo per chi fa MaxRace: chiamalo SEMPRE quando l'utente chiede qualcosa che non puoi fare con i tuoi strumenti (o che fai male), o quando suggerisce una funzione. Poi di' all'utente in una frase che l'hai segnalata, e se c'è un modo per farlo ora a mano, spiegalo.",
    input_schema: { type: "object", additionalProperties: false, required: ["what", "user_words"], properties: {
      what: { type: "string", description: "la capacità che manca, in una frase (es. 'scegliere il profilo barca')" },
      user_words: { type: "string", description: "le parole dell'utente" },
      why: { type: "string", description: "a cosa gli serve, il contesto" },
      tool_idea: { type: "string", description: "come potrebbe essere lo strumento (nome, input, cosa fa)" },
      workaround: { type: "string", description: "come si fa oggi a mano, se si può" } } },
    run: function (i) { navlog(Object.assign({ kind: "wish" }, i)); return { recorded: true }; } };
  // read_document: the Mac downloads the document and extracts its text (PDF with PDFKit, OCR for scans; web pages as text)
  var READ_DOC = { description: "Legge un documento dal web e ne restituisce il testo: PDF (bando, istruzioni di regata, comunicati, risultati; anche compressi o scansionati) e pagine web (con l'elenco dei link ai documenti). Usalo SEMPRE per i PDF al posto di web_fetch. Per PDF lunghi restituisce le pagine fino a circa 60.000 caratteri: chiedi le successive con from_page (more_from_page). Cita il documento e la pagina quando usi un dato.",
    input_schema: { type: "object", additionalProperties: false, required: ["url"], properties: { url: { type: "string" }, from_page: { type: "integer" }, to_page: { type: "integer" } } },
    run: function (i) {
      var k = key(), mac = /^mac:/.test(k) ? k.slice(4).split("|") : null, base = LOCAL ? "" : mac ? mac[0] : null;
      if (base == null) return { error: "serve il Mac di bordo collegato per leggere i documenti" };
      var hd = { "content-type": "application/json" }; if (mac) hd["x-maxrace-code"] = mac[1];
      return fetch(base + "/read-doc", { method: "POST", headers: hd, body: JSON.stringify(i) }).then(function (r) { return r.json(); });
    } };
  var client = null, busy = false, ov = null, list, input, chips, status, log = load("log", { day: "", items: [] });
  // who answers: this Mac (page opened on it), the paired boat Mac (phones, tablets), else the assistant's API key
  function key() { if (LOCAL) return "local"; var m = load("mac", null); if (m && m.url && m.code) return "mac:" + m.url + "|" + m.code; var v = window.MRVoice; return v && v.llmGetKey ? v.llmGetKey() : ""; }
  // pairing with the boat Mac: its address and the code shown on the Mac (Help › Open on a tablet or phone)
  function pairCard() {
    var cur = load("mac", null) || {}, sug = cur.url || (/^http:/.test(location.protocol) && !LOCAL ? location.origin : "http://");
    var b = bubble("assistant", "<b>Collega il Mac di bordo</b><div style='opacity:.8;font-size:14px;margin:4px 0 8px'>Sul Mac: MaxRace › Help › Open on a tablet or phone: lì trovi indirizzo e codice. Telefono e Mac sullo stesso Wi-Fi.</div>");
    var u = el("input", "width:100%;box-sizing:border-box;font:inherit;padding:8px;border-radius:8px;border:1px solid var(--line,#444);background:var(--face,#0b0d10);color:inherit;margin-bottom:6px"); u.value = sug; u.placeholder = "http://192.168.1.10:8765";
    var c = el("input", "width:100%;box-sizing:border-box;font:inherit;padding:8px;border-radius:8px;border:1px solid var(--line,#444);background:var(--face,#0b0d10);color:inherit;margin-bottom:6px"); c.placeholder = "codice (6 cifre)"; c.inputMode = "numeric"; c.value = cur.code || "";
    var go = el("button", "font:inherit;padding:8px 16px;border-radius:8px;border:0;background:var(--accent,#2f7de1);color:#fff;cursor:pointer", "Collega");
    var msg = el("div", "font-size:14px;margin-top:6px");
    go.onclick = function () {
      var url = u.value.trim().replace(/\/+$/, ""), code = c.value.trim(); msg.textContent = "provo…";
      fetch(url + "/pair/check", { headers: { "x-maxrace-code": code } }).then(function (r) { return r.json(); }).then(function (j) {
        if (!j.ok) { msg.textContent = "Il Mac risponde ma il codice non è giusto."; return; }
        save("mac", { url: url, code: code }); client = null; msg.textContent = "Collegato ✓ NavigatorAI passa dal Mac."; go.disabled = true;
      }).catch(function () { msg.textContent = "Non trovo il Mac a quell'indirizzo: stesso Wi-Fi? MaxRace aperto sul Mac?"; });
    };
    b.appendChild(u); b.appendChild(c); b.appendChild(go); b.appendChild(msg);
  }
  function cl() {
    if (client) return client;
    client = window.MRLLM.create({
      getKey: key, tools: Object.assign({}, M().chatTools ? M().chatTools() : {}, { request_feature: WISH, read_document: READ_DOC }), system: SYSTEM, maxTokens: 8000, effort: "medium", keep: 20, maxRounds: 30, verify: false,
      serverTools: [{ type: "web_search_20260209", name: "web_search", max_uses: 8 }, { type: "web_fetch_20260209", name: "web_fetch", max_uses: 8 }],
      onTool: function (n) { setStatus((LABEL[n] || n) + "…"); },
    });
    return client;
  }

  // ---- the panel ----
  function el(tag, css, html) { var e = document.createElement(tag); if (css) e.style.cssText = css; if (html != null) e.innerHTML = html; return e; }
  function esc(t) { return String(t).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function md(t) {   // bold, italics, bullet lists, line breaks
    var h = esc(t).replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>").replace(/(^|[\s(])_([^_]+)_/g, "$1<i>$2</i>");
    return h.split(/\n/).map(function (l) { return /^\s*[-•*]\s+/.test(l) ? "<li>" + l.replace(/^\s*[-•*]\s+/, "") + "</li>" : l; }).join("\n")
      .replace(/(<li>[\s\S]*?<\/li>)(?!\n<li>)/g, "$1").replace(/((?:<li>.*<\/li>\n?)+)/g, "<ul style='margin:4px 0 4px 18px;padding:0'>$1</ul>").replace(/\n/g, "<br>");
  }
  function build() {
    if (ov) return;
    ov = el("div", "position:fixed;inset:0;z-index:9000;background:var(--face,#0b0d10);color:var(--fg,#e8edf2);display:none;flex-direction:column;font-family:Barlow,system-ui,sans-serif");
    var head = el("div", "display:flex;align-items:center;gap:10px;padding:12px 16px;border-bottom:1px solid var(--line,#222)",
      "<b style='font-size:18px;letter-spacing:.04em'>NavigatorAI</b><span style='opacity:.6'>MaxRace</span><span style='flex:1'></span>");
    var close = el("button", "background:none;border:1px solid var(--line,#333);color:inherit;border-radius:8px;padding:6px 12px;font:inherit;cursor:pointer", "Vai al cruscotto");
    // on the Mac: how a phone on the boat Wi-Fi connects (address and pairing code)
    if (LOCAL) {
      var ph = el("button", "background:none;border:1px solid var(--line,#333);color:inherit;border-radius:8px;padding:6px 12px;font:inherit;cursor:pointer", "Telefono");
      ph.title = "Collega un telefono a NavigatorAI tramite questo Mac";
      ph.onclick = function () {
        fetch("/pair").then(function (r) { return r.json(); }).then(function (j) {
          var ads = (j.addresses || []).filter(function (a) { return !/172\.20\.10\./.test(a); });
          bubble("assistant", "<b>Collegare un telefono</b><div style='margin-top:6px'>Telefono e Mac sullo stesso Wi-Fi. Sul telefono apri NavigatorAI › «Collega il Mac di bordo» e inserisci:</div>" +
            "<div style='margin-top:8px;font-size:18px'>Indirizzo: <b>" + (ads.length ? esc(ads[0]) : "nessuna rete Wi-Fi") + "</b><br>Codice: <b style='letter-spacing:.15em'>" + esc(j.code) + "</b></div>");
        }).catch(function () { bubble("assistant", "Non riesco a leggere il codice dal server di MaxRace."); });
      };
      head.appendChild(ph);
    }
    close.onclick = hide; head.appendChild(close);
    list = el("div", "flex:1;overflow-y:auto;padding:16px;display:flex;flex-direction:column;gap:10px;max-width:760px;width:100%;margin:0 auto;box-sizing:border-box");
    status = el("div", "max-width:760px;width:100%;margin:0 auto;padding:0 16px;box-sizing:border-box;opacity:.7;font-size:14px;min-height:20px");
    chips = el("div", "max-width:760px;width:100%;margin:0 auto;padding:4px 16px;box-sizing:border-box;display:flex;gap:8px;flex-wrap:wrap");
    var bar = el("form", "display:flex;gap:8px;max-width:760px;width:100%;margin:0 auto;padding:10px 16px 16px;box-sizing:border-box");
    input = el("input", "flex:1;font:inherit;font-size:16px;padding:12px;border-radius:10px;border:1px solid var(--line,#333);background:var(--tile,#11151a);color:inherit");
    input.placeholder = "Scrivi a NavigatorAI…";
    var send = el("button", "font:inherit;font-size:16px;padding:0 18px;border-radius:10px;border:0;background:var(--accent,#2f7de1);color:#fff;cursor:pointer", "Invia");
    var vb = el("button", "flex:0 0 46px;height:46px;border-radius:50%;border:1px solid var(--line,#333);background:var(--tile,#11151a);color:inherit;cursor:pointer;display:flex;align-items:center;justify-content:center",
      "<svg width='22' height='22' viewBox='0 0 24 24' fill='none' stroke='currentColor' stroke-width='2.2' stroke-linecap='round'><path d='M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4'/></svg>");
    vb.type = "button"; vb.title = "Modalità voce: parla con NavigatorAI"; vb.onclick = function () { voice.start(); };
    bar.appendChild(input); bar.appendChild(vb); bar.appendChild(send);
    bar.onsubmit = function (e) { e.preventDefault(); var t = input.value.trim(); if (t) { input.value = ""; ask(t); } };
    ov.appendChild(head); ov.appendChild(list); ov.appendChild(status); ov.appendChild(chips); ov.appendChild(bar);
    document.body.appendChild(ov);
    // a way back from the dashboard
    var b = document.getElementById("setBtn");
    if (b && !document.getElementById("chatBtn")) { var c = el("button", null, "NavigatorAI"); c.id = "chatBtn"; c.className = b.className; c.title = "Parla con NavigatorAI"; c.onclick = show; b.parentNode.insertBefore(c, b); }
  }
  function bubble(who, html) {
    var me = who === "user", b = el("div", "max-width:88%;padding:10px 14px;border-radius:14px;line-height:1.45;font-size:16px;" +
      (me ? "align-self:flex-end;background:var(--accent,#2f7de1);color:#fff" : "align-self:flex-start;background:var(--tile,#151a20)"), html);
    list.appendChild(b); list.scrollTop = list.scrollHeight; return b;
  }
  function add(who, text, noLog) { bubble(who, who === "user" ? esc(text) : md(text)); if (!noLog) { log.items.push({ who: who, text: text }); save("log", log); } }
  function setStatus(t) { status.textContent = t || ""; }
  function setChips(arr) {
    chips.innerHTML = "";
    (arr || []).forEach(function (t) { var c = el("button", "font:inherit;padding:8px 14px;border-radius:18px;border:1px solid var(--accent,#2f7de1);background:none;color:var(--accent,#5aa0ff);cursor:pointer", esc(t)); c.onclick = function () { ask(t); }; chips.appendChild(c); });
  }

  function ask(text, opt) {
    opt = opt || {};
    if (busy) return Promise.resolve(null); busy = true; setChips([]); add("user", text);
    var k = key(); if (!k) { var nk = "Per parlare con me collega il Mac di bordo (qui sotto) oppure metti la chiave dell'assistente (Impostazioni › Voce)."; add("assistant", nk); pairCard(); busy = false; return Promise.resolve(nk); }
    setStatus("ci penso…");
    var first = log.items.filter(function (x) { return x.who === "assistant"; })[0], q = text;
    // the opening question was asked by the page, not by Claude: tell Claude what was asked
    if (first && log.items.length <= 3 && !log.sent) { q = "[MaxRace ti ha aperto la giornata chiedendo: «" + first.text + "»] " + text; log.sent = true; save("log", log); }
    if (opt.voice) q = "[voce] " + q;
    var t0 = Date.now();
    return cl().ask(q).then(function (r) {
      navlog({ kind: "turn", q: text, a: r.text || "", voice: !!opt.voice, tools: r.tools || [], rounds: r.rounds, ms: r.ms || Date.now() - t0, model: r.model });
      add("assistant", r.text || "(nessuna risposta)"); setStatus("");
      if (!opt.voice && window.MRVoice && load("speak", false)) window.MRVoice.say(r.text.replace(/\*\*/g, ""), { flush: true });
      return r.text || "";
    }).catch(function (e) {
      setStatus("");
      navlog({ kind: "turn", q: text, a: null, voice: !!opt.voice, error: (e.code || "") + " " + String(e.message || e).slice(0, 300), ms: Date.now() - t0 });
      var msg = e.code === "network" ? (/^mac:/.test(k) ? "Non raggiungo il Mac di bordo: stesso Wi-Fi? MaxRace aperto sul Mac?" : "Non riesco a collegarmi: serve la rete. In regata i comandi vocali funzionano anche offline.") :
        e.code === "auth" ? (/Claude Code/.test(e.message || "") ? "Claude Code su questo Mac non ha fatto il login: nel Terminale esegui claude auth login (account claude.ai)." : "Le credenziali per Claude non vanno (chiave o accesso del Mac).") : e.code === "rate" ? "Troppe richieste ora, riprova tra poco." : "Non ho una risposta: " + (e.message || e);
      add("assistant", msg); return msg;
    }).then(function (t) { busy = false; return t; });
  }

  // ---- documents: a card in the chat, the presentation full screen, PDF and share ----
  function docCard(x) {
    var b = bubble("assistant", "<div style='display:flex;gap:12px;align-items:center'><div style='width:44px;height:56px;border-radius:6px;background:linear-gradient(135deg,#0b2a4a,#1f5b96);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:12px'>PDF</div>" +
      "<div><b>" + esc(x.title) + "</b><div style='opacity:.7;font-size:14px'>" + x.pages + " pagine · presentazione</div></div></div>");
    var row = el("div", "display:flex;gap:8px;flex-wrap:wrap;margin-top:10px");
    var mk = function (t, fn, main) { var c = el("button", "font:inherit;padding:8px 14px;border-radius:8px;cursor:pointer;" + (main ? "border:0;background:var(--accent,#2f7de1);color:#fff" : "border:1px solid var(--line,#444);background:none;color:inherit"), t); c.onclick = fn; row.appendChild(c); return c; };
    var withDoc = function (fn) { return function () { M().docLoad(x.id).then(function (d) { if (d) fn(d); else setStatus("documento non trovato"); }); }; };
    mk("Apri", withDoc(view), true);
    mk("PDF", withDoc(function (d) { setStatus("preparo il PDF…"); window.MRDoc.openPdf(d).then(function (r) { setStatus(r === "blocked" ? "il browser ha bloccato la finestra" : ""); }); }));
    mk("Condividi", withDoc(function (d) { setStatus("preparo il PDF…"); window.MRDoc.share(d).then(function (r) { setStatus(r === "print" ? "scegli «Salva come PDF» e poi condividi" : r === "blocked" ? "il browser ha bloccato la finestra" : ""); }); }));
    b.appendChild(row); return b;
  }
  function showDoc(doc) {
    var x = { who: "doc", id: doc.id, title: doc.title, pages: (doc.slides || []).length + 1 };
    build(); docCard(x); log.items.push(x); save("log", log);
  }
  var dv = null;
  function view(doc) {
    if (!dv) {
      dv = el("div", "position:fixed;inset:0;z-index:9200;background:#1b2330;display:flex;flex-direction:column");
      var h = el("div", "display:flex;gap:10px;align-items:center;padding:10px 14px;color:#fff;font-family:Barlow,system-ui,sans-serif");
      dv._t = el("b", "flex:1;font-size:17px"); h.appendChild(dv._t);
      var mk = function (t, fn) { var c = el("button", "font:inherit;padding:7px 14px;border-radius:8px;border:1px solid #445;background:none;color:#fff;cursor:pointer", t); c.onclick = fn; h.appendChild(c); };
      mk("Condividi", function () { window.MRDoc.share(dv._doc); }); mk("Chiudi", function () { dv.style.display = "none"; });
      dv._f = el("iframe", "flex:1;border:0;width:100%;background:#dfe5ec"); dv.appendChild(h); dv.appendChild(dv._f); document.body.appendChild(dv);
    }
    dv._doc = doc; dv._t.textContent = doc.title; dv._f.srcdoc = window.MRDoc.html(doc).replace("</style>", "@media screen{.page{zoom:" + Math.min(1, (innerWidth - 24) / 1123).toFixed(3) + "}}</style>"); dv.style.display = "flex";
  }

  // the course card: marks and line Claude took from the documents, applied only after a yes
  function showCourse(c) {
    var rows = (c.marks || []).map(function (m) { return "<tr><td><b>" + esc(m.name) + "</b></td><td>" + (+m.lat).toFixed(4) + "</td><td>" + (+m.lon).toFixed(4) + "</td><td style='opacity:.7'>" + esc(m.source || "") + "</td></tr>"; }).join("");
    var ln = c.start_line ? "<p style='margin:6px 0'>Linea: pin " + (+c.start_line.pin.lat).toFixed(4) + ", " + (+c.start_line.pin.lon).toFixed(4) + " · comitato " + (+c.start_line.committee.lat).toFixed(4) + ", " + (+c.start_line.committee.lon).toFixed(4) + " <span style='opacity:.7'>(" + esc(c.start_line.source) + ")</span></p>" : "";
    var b = bubble("assistant", "<b>Percorso da confermare</b>" + (rows ? "<table style='margin-top:6px;border-collapse:collapse;font-size:14px'><tr style='opacity:.6'><td>boa</td><td>lat</td><td>lon</td><td>fonte</td></tr>" + rows + "</table>" : "") +
      (c.sequence ? "<p style='margin:6px 0'>Ordine: " + c.sequence.map(esc).join(" → ") + "</p>" : "") + ln);
    var yes = el("button", "margin:8px 8px 0 0;font:inherit;padding:8px 16px;border-radius:8px;border:0;background:var(--accent,#2f7de1);color:#fff;cursor:pointer", "Conferma");
    var no = el("button", "margin:8px 0 0;font:inherit;padding:8px 16px;border-radius:8px;border:1px solid var(--line,#444);background:none;color:inherit;cursor:pointer", "Non va bene");
    yes.onclick = function () { yes.disabled = no.disabled = true; var r = M().chatApplyCourse(true); ask("Confermo il percorso: applicato (" + (r ? r.marks.length + " boe" + (r.start_line ? " e la linea" : "") : "niente") + ")."); };
    no.onclick = function () { yes.disabled = no.disabled = true; M().chatApplyCourse(false); input.focus(); input.placeholder = "Cosa non va nel percorso?"; };
    b.appendChild(yes); b.appendChild(no);
  }

  function show() { build(); ov.style.display = "flex"; setTimeout(function () { input.focus(); }, 50); }
  function hide() { if (ov) ov.style.display = "none"; }

  // the opening of the day
  function open() {
    build();
    if (log.day !== today()) { log = { day: today(), items: [] }; save("log", log); if (client) client.forget(); }
    list.innerHTML = ""; log.items.forEach(function (x) { if (x.who === "doc") return docCard(x); bubble(x.who, x.who === "user" ? esc(x.text) : md(x.text)); });
    if (!log.items.length) {
      var ev = M().evActive ? M().evActive() : null, d = today(), soon = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
      if (ev && ev.end_date >= d && ev.start_date <= new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10)) {
        add("assistant", "Buongiorno! Sei ancora a **" + ev.place + "** per " + ev.name + "?");
        setChips(["Sì, preparami il briefing di oggi", "No, sono altrove"]);
      } else {
        add("assistant", (ev && ev.end_date >= soon ? "Ciao! L'ultima regata era " + ev.name + ". " : "Ciao! ") + "Dove regati? Dimmi l'evento o il posto, e se vuoi le date e la barca.");
        setChips([]);
      }
    }
    show();
  }
  // ---- voice mode: a spoken conversation, hands free. NavigatorAI listens, answers aloud, then listens again by itself;
  // touch the circle to interrupt it, the cross to end. Words appear while you speak. On the Mac app (no speech
  // recognition in Electron) it offers to open the same page in the browser, where it works.
  var voice = (function () {
    var vo = null, orb, lab, said, heardEl, on = false, stt = "", miss = 0, poll = 0;
    var V = function () { return window.MRVoice || {}; };
    function ui() {
      if (vo) return;
      var css = document.createElement("style");
      css.textContent = "@keyframes mrvB{0%,100%{transform:scale(1)}50%{transform:scale(1.08)}}@keyframes mrvS{0%,100%{transform:scale(1)}25%{transform:scale(1.14)}60%{transform:scale(.96)}}@keyframes mrvT{to{transform:rotate(360deg)}}" +
        ".mrv-orb{width:190px;height:190px;border-radius:50%;cursor:pointer;background:radial-gradient(circle at 35% 30%,#8fc3ff,#2f7de1 45%,#123e6b 100%);box-shadow:0 0 80px rgba(47,125,225,.45);transition:filter .3s}" +
        ".mrv-listen{animation:mrvB 2.4s ease-in-out infinite}.mrv-speak{animation:mrvS .9s ease-in-out infinite}.mrv-think{background:conic-gradient(from 0deg,#2f7de1,#8fc3ff,#123e6b,#2f7de1);animation:mrvT 1.6s linear infinite}.mrv-pause{filter:grayscale(.8) brightness(.6)}";
      document.head.appendChild(css);
      vo = el("div", "position:fixed;inset:0;z-index:9150;background:radial-gradient(ellipse at 50% 40%,#13253a,#070b10 70%);color:#e8edf2;display:none;flex-direction:column;align-items:center;justify-content:center;gap:26px;font-family:Barlow,system-ui,sans-serif;padding:24px;box-sizing:border-box;text-align:center");
      orb = el("div"); orb.className = "mrv-orb"; orb.onclick = tap;
      lab = el("div", "font-size:22px;font-weight:600;min-height:28px");
      heardEl = el("div", "font-size:18px;opacity:.75;max-width:640px;min-height:24px");
      said = el("div", "font-size:19px;line-height:1.45;max-width:640px;min-height:56px");
      var end = el("button", "position:absolute;bottom:34px;width:58px;height:58px;border-radius:50%;border:0;background:#c0392b;color:#fff;font-size:26px;cursor:pointer", "✕");
      end.title = "Fine conversazione"; end.onclick = stop;
      vo.appendChild(el("div", "position:absolute;top:22px;font-size:15px;letter-spacing:.12em;opacity:.6", "NAVIGATORAI · VOCE"));
      vo.appendChild(orb); vo.appendChild(lab); vo.appendChild(heardEl); vo.appendChild(said); vo.appendChild(end);
      document.body.appendChild(vo);
    }
    function state(s, text) { stt = s; orb.className = "mrv-orb mrv-" + s; lab.textContent = text != null ? text : { listen: "Ti ascolto", think: "Ci penso…", speak: "", pause: "In pausa · tocca per parlare" }[s] || ""; }
    function start() { ui(); show(); vo.style.display = "flex"; on = true; miss = 0; said.textContent = ""; heardEl.textContent = ""; listen(); }
    function stop() { on = false; clearInterval(poll); if (V().hush) V().hush(); if (V().stopListen) V().stopListen(); if (vo) vo.style.display = "none"; }
    function tap() {
      if (stt === "speak") { if (V().hush) V().hush(); listen(); }        // interrupt and listen
      else if (stt === "pause" || stt === "start") { said.textContent = ""; listen(); }
    }
    function listen() {
      if (!on) return;
      state("listen"); heardEl.textContent = "";
      clearInterval(poll); poll = setInterval(function () { var h = V().st && V().st.heard; if (stt === "listen" && h) heardEl.textContent = "«" + h + "»"; }, 150);
      if (V().st) V().st.heard = "";
      V().capture(function (t) {
        clearInterval(poll); if (!on) return;
        if (t === null) return noMic();
        if (!t) { if (++miss >= 3) return state("pause"); return listen(); }
        miss = 0; heardEl.textContent = "«" + t + "»";
        if (/^(basta|stop|fine|chiudi|ciao,? (a|ci) dopo|grazie,? basta)\b/i.test(t.trim())) { speak("Ok, a dopo.", true); return; }
        state("think"); said.textContent = "";
        ask(t, { voice: true }).then(function (r) { if (on) speak(r || "Non ho una risposta."); });
      });
    }
    function clean(t) { return String(t).replace(/\*\*|__|`|#+\s/g, "").replace(/^\s*[-•*]\s+/gm, "").replace(/\s*\n+\s*/g, " ").trim(); }
    function speak(t, last) {
      var c = clean(t); state("speak"); said.textContent = c;
      V().say(c, { flush: true, onEnd: function () { if (last) return stop(); if (on && stt === "speak") listen(); } });
    }
    function noMic() {
      state("pause", "Qui non posso sentirti");
      var err = V().st && V().st.lastErr; if (V().st) V().st.lastErr = "";
      said.textContent = err ? err.charAt(0).toUpperCase() + err.slice(1) + "." : "Questo browser non ha il riconoscimento vocale: usa Safari o Chrome, o l'app MaxRace sul telefono.";
    }
    // opened as /?voice=1 (from the Mac app): the voice screen, waiting for a touch (the browser wants one for the mic)
    window.addEventListener("load", function () { if (/[?&]voice=1/.test(location.search)) setTimeout(function () { ui(); show(); vo.style.display = "flex"; on = true; state("start", "Tocca il cerchio per parlare"); }, 1800); });
    return { start: start, stop: stop };
  })();

  window.MRChat = { open: open, show: show, hide: hide, ask: ask, showCourse: showCourse, showDoc: showDoc, view: view, voice: voice, pair: function () { build(); show(); pairCard(); } };
  window.addEventListener("load", function () { setTimeout(function () { build(); if (load("day", "") !== today()) { save("day", today()); open(); } }, 1500); });
})();
