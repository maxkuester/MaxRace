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
      "Taratura: guarda calibration; se oggi non è stata fatta, c'è vento (almeno 5 nodi) e mancano almeno 25 minuti alla partenza, proponi la routine di calibrazione (circa 15 minuti) e avviala con start_calibration solo se l'utente dice sì.",
      "Storico: con area_history guarda i giorni passati su questo campo di regata e di' quale modello ha funzionato meglio qui, se ci sono dati.",
    ].join(" ");
  };
  var LABEL = { get_context: "leggo lo stato di MaxRace", set_event: "imposto l'evento", load_weather: "scarico i modelli meteo e la corrente", weather_outlook: "confronto le previsioni dei modelli",
    route_scenarios: "calcolo le rotte con ogni modello", propose_course: "preparo il percorso da confermare" };

  var client = null, busy = false, ov = null, list, input, chips, status, log = load("log", { day: "", items: [] });
  function key() { if (LOCAL) return "local"; var v = window.MRVoice; return v && v.llmGetKey ? v.llmGetKey() : ""; }
  function cl() {
    if (client) return client;
    client = window.MRLLM.create({
      getKey: key, tools: M().chatTools ? M().chatTools() : {}, system: SYSTEM, maxTokens: 8000, effort: "medium", keep: 20, maxRounds: 30, verify: false,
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
    close.onclick = hide; head.appendChild(close);
    list = el("div", "flex:1;overflow-y:auto;padding:16px;display:flex;flex-direction:column;gap:10px;max-width:760px;width:100%;margin:0 auto;box-sizing:border-box");
    status = el("div", "max-width:760px;width:100%;margin:0 auto;padding:0 16px;box-sizing:border-box;opacity:.7;font-size:14px;min-height:20px");
    chips = el("div", "max-width:760px;width:100%;margin:0 auto;padding:4px 16px;box-sizing:border-box;display:flex;gap:8px;flex-wrap:wrap");
    var bar = el("form", "display:flex;gap:8px;max-width:760px;width:100%;margin:0 auto;padding:10px 16px 16px;box-sizing:border-box");
    input = el("input", "flex:1;font:inherit;font-size:16px;padding:12px;border-radius:10px;border:1px solid var(--line,#333);background:var(--tile,#11151a);color:inherit");
    input.placeholder = "Scrivi a NavigatorAI…";
    var send = el("button", "font:inherit;font-size:16px;padding:0 18px;border-radius:10px;border:0;background:var(--accent,#2f7de1);color:#fff;cursor:pointer", "Invia");
    bar.appendChild(input); bar.appendChild(send);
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

  function ask(text) {
    if (busy) return; busy = true; setChips([]); add("user", text);
    var k = key(); if (!k) { add("assistant", "Per parlare con me serve la chiave dell'assistente (Impostazioni › Voce), oppure apri MaxRace dal Mac."); busy = false; return; }
    setStatus("ci penso…");
    var first = log.items.filter(function (x) { return x.who === "assistant"; })[0], q = text;
    // the opening question was asked by the page, not by Claude: tell Claude what was asked
    if (first && log.items.length <= 3 && !log.sent) { q = "[MaxRace ti ha aperto la giornata chiedendo: «" + first.text + "»] " + text; log.sent = true; save("log", log); }
    cl().ask(q).then(function (r) {
      add("assistant", r.text || "(nessuna risposta)"); setStatus("");
      if (window.MRVoice && load("speak", false)) window.MRVoice.say(r.text.replace(/\*\*/g, ""), { flush: true });
    }).catch(function (e) {
      setStatus("");
      add("assistant", e.code === "network" ? "Non riesco a collegarmi: serve la rete. In regata i comandi vocali funzionano anche offline." :
        e.code === "auth" ? (/Claude Code/.test(e.message || "") ? "Claude Code su questo Mac non ha fatto il login: nel Terminale esegui claude auth login (account claude.ai)." : "Le credenziali per Claude non vanno (chiave o accesso del Mac).") : e.code === "rate" ? "Troppe richieste ora, riprova tra poco." : "Non ho una risposta: " + (e.message || e));
    }).then(function () { busy = false; });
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
    list.innerHTML = ""; log.items.forEach(function (x) { bubble(x.who, x.who === "user" ? esc(x.text) : md(x.text)); });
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
  window.MRChat = { open: open, show: show, hide: hide, ask: ask, showCourse: showCourse };
  window.addEventListener("load", function () { setTimeout(function () { build(); if (load("day", "") !== today()) { save("day", today()); open(); } }, 1500); });
})();
