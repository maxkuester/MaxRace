// MaxRace calibration routine: one button (or NavigatorAI's question when there is time and wind) that walks the crew through
// the on-board calibration, step by step, on screen and by voice:
//   1. speed and compass: a steady course 45 s, the opposite course, twice (speedcal.js pairs the runs)
//   2. manoeuvres: beat 30 s, tack, beat 30 s, bear away to a reach, luff up (calib.js measures turn rate and losses)
// The steps themselves run in voice.js; this shows where you are, live numbers, and at the end the results with Apply.
// Every result is kept in the boat's calibration history (MRT.calRecord).
// The offer: no routine done today, moving, wind at least 5 kn, and at least 25 min before the first warning signal
// (the countdown, or the event's first warning time) -> "Calibriamo gli strumenti oggi?" once a day, on screen and by voice.
(function () {
  "use strict";
  var M = function () { return window.MRT || {}; }, V = function () { return window.MRVoice || {}; };
  var fin = function (v) { return typeof v === "number" && isFinite(v); };
  var today = function () { return new Date().toISOString().slice(0, 10); };
  function load(k, d) { try { var v = localStorage.getItem("mrcal." + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }
  function save(k, v) { try { localStorage.setItem("mrcal." + k, JSON.stringify(v)); } catch (e) {} }
  function el(tag, css, html) { var e = document.createElement(tag); if (css) e.style.cssText = css; if (html != null) e.innerHTML = html; return e; }

  var ov = null, body, stepEl, aimEl, barEl, liveEl, listEl, timer = 0, run = null;
  var PHASES = [
    { kind: "speed", title: "Velocità e bussola", what: "Rotta costante 45 s, poi la rotta opposta, due volte. La corrente si annulla nella coppia.", minutes: 6 },
    { kind: "manoeuvres", title: "Manovre", what: "Bolina 30 s, virata, bolina 30 s, poggia al traverso, orza di bolina.", minutes: 5 },
  ];
  function build() {
    if (ov) return;
    ov = el("div", "position:fixed;inset:0;z-index:9100;background:var(--face,#0b0d10);color:var(--fg,#e8edf2);display:none;flex-direction:column;font-family:Barlow,system-ui,sans-serif");
    var head = el("div", "display:flex;align-items:center;gap:10px;padding:12px 16px;border-bottom:1px solid var(--line,#222)", "<b style='font-size:18px'>Calibrazione strumenti</b><span style='flex:1'></span>");
    var stop = el("button", "background:none;border:1px solid var(--line,#333);color:inherit;border-radius:8px;padding:6px 12px;font:inherit;cursor:pointer", "Interrompi");
    stop.onclick = abort; head.appendChild(stop);
    body = el("div", "flex:1;overflow-y:auto;padding:16px;max-width:720px;width:100%;margin:0 auto;box-sizing:border-box");
    listEl = el("div", "display:flex;gap:8px;margin-bottom:16px");
    stepEl = el("div", "font-size:26px;line-height:1.3;font-weight:700;margin:12px 0");
    aimEl = el("div", "display:none;align-items:center;gap:18px;margin:4px 0 14px;padding:14px 18px;border-radius:14px;border:2px solid var(--line,#333)");
    barEl = el("div", "height:14px;border-radius:7px;background:var(--line,#222);overflow:hidden", "<div style='height:100%;width:0;background:var(--accent,#2f7de1);transition:width .4s'></div>");
    liveEl = el("div", "margin-top:16px;font-size:18px;opacity:.85;font-variant-numeric:tabular-nums");
    body.appendChild(listEl); body.appendChild(stepEl); body.appendChild(aimEl); body.appendChild(barEl); body.appendChild(liveEl);
    ov.appendChild(head); ov.appendChild(body); document.body.appendChild(ov);
  }
  function phaseList(active, done) {
    listEl.innerHTML = PHASES.map(function (p, i) {
      var st = done[i] ? "✓ " : i === active ? "● " : "";
      return "<div style='flex:1;padding:10px;border-radius:10px;border:1px solid " + (i === active ? "var(--accent,#2f7de1)" : "var(--line,#333)") + ";opacity:" + (i === active || done[i] ? 1 : .6) + "'><b>" + st + p.title + "</b><div style='font-size:13px;opacity:.75;margin-top:4px'>" + p.what + "</div></div>";
    }).join("");
  }
  function tick() {
    var c = V().st && V().st.cal, S = M().own ? M().own() : {};
    if (c && c.steps && c.steps[c.step]) {
      var p = c.steps[c.step], hold = p.hold || c.hold || 0;
      stepEl.textContent = p.say;
      barEl.firstChild.style.width = hold ? Math.min(100, 100 * (c.since || 0) / hold) + "%" : "0";
      barEl.style.visibility = hold ? "visible" : "hidden";
    }
    // what to hold: the course (speed) or the wind angle (manoeuvres), and how far off you are
    var a = c && c.aim, d3 = function (v) { return ("00" + Math.round(((v % 360) + 360) % 360)).slice(-3) + "°"; };
    if (a && fin(a.target)) {
      var col = a.ok ? "#18a058" : "#e8912c", big = a.kind === "hdg" ? "TIENI " + d3(a.target) : "TWA " + Math.round(a.target) + "°";
      var now = a.kind === "hdg" ? "HDG " + (fin(a.now) ? d3(a.now) : "--") : "TWA " + (fin(a.now) ? Math.round(a.now) + "°" : "--");
      var hint = a.why ? a.why : a.ok ? "in rotta ✓" : !fin(a.off) ? "" : a.kind === "hdg" ? "porta la prua " + Math.round(Math.abs(a.off)) + "° a " + (a.off > 0 ? "sinistra" : "dritta") : (a.off > 0 ? "orza " : "poggia ") + Math.round(Math.abs(a.off)) + "°";
      aimEl.style.display = "flex"; aimEl.style.borderColor = col;
      aimEl.innerHTML = "<div style='font-size:44px;font-weight:800;letter-spacing:.02em'>" + big + "</div><div style='font-size:20px;line-height:1.3'><div style='opacity:.8'>" + now + "</div><div style='color:" + col + ";font-weight:700'>" + hint + "</div></div>";
    } else aimEl.style.display = "none";
    var f = function (v, d) { return fin(v) ? v.toFixed(d) : "--"; };
    liveEl.innerHTML = "HDG " + f(S.hdg, 0) + "° · COG " + f(S.cog, 0) + "° · BSP " + f(S.bsp, 1) + " · SOG " + f(S.sog, 1) + " · TWA " + f(S.twa, 0) + "° · TWS " + f(S.tws, 1);
  }
  function start(which) {
    build(); if (run) return;
    var v = V(); if (!v.speedCalibrate || !v.calibrate) return;
    run = { phases: which === "speed" ? [0] : which === "manoeuvres" ? [1] : [0, 1], i: 0, done: {}, res: {} };
    save("day", today()); hideOffer();
    ov.style.display = "flex"; timer = setInterval(tick, 500); next();
  }
  function next() {
    if (run.i >= run.phases.length) return finish();
    var k = run.phases[run.i]; phaseList(k, run.done);
    var cb = function (rec) { run.res[PHASES[k].kind] = rec; run.done[k] = true; run.i++; setTimeout(next, 3000); };
    if (PHASES[k].kind === "speed") V().speedCalibrate(cb); else V().calibrate(cb);
  }
  function finish() {
    clearInterval(timer); phaseList(-1, run.done);
    var r = run.res, f2 = function (v, d) { return fin(v) ? v.toFixed(d) : "--"; }, html = "<b>Fatto.</b>";
    if (r.speed) html += "<p>Velocità: fattore <b>" + f2(r.speed.factor, 3) + "</b>, bussola <b>" + (fin(r.speed.compass_offset) ? (r.speed.compass_offset > 0 ? "+" : "") + r.speed.compass_offset.toFixed(1) + "°" : "--") + "</b> da " + (r.speed.pairs || 0) + " coppie" + (r.speed.usable ? " — utilizzabile." : " — non abbastanza sicuro, non lo applico.") + "</p>";
    if (r.manoeuvres) html += "<p>Manovre: accostata " + f2(r.manoeuvres.turn_rate, 1) + " °/s, virata " + f2(r.manoeuvres.tack_loss_s, 1) + " s, orzata " + f2(r.manoeuvres.luff_loss_s, 1) + " s" + (fin(r.manoeuvres.twd_tack_diff) ? ", vento vero fra le mure " + r.manoeuvres.twd_tack_diff + "°" : "") + ".</p>";
    stepEl.innerHTML = html; barEl.style.visibility = "hidden";
    var row = el("div", "display:flex;gap:10px;flex-wrap:wrap;margin-top:12px");
    var btn = function (t, fn, main) { var b = el("button", "font:inherit;font-size:17px;padding:10px 18px;border-radius:10px;cursor:pointer;" + (main ? "border:0;background:var(--accent,#2f7de1);color:#fff" : "border:1px solid var(--line,#444);background:none;color:inherit"), t); b.onclick = fn; row.appendChild(b); return b; };
    if (r.speed && r.speed.usable) btn("Applica velocità e bussola", function () { V().speedApply(); this.disabled = true; this.textContent = "Applicata"; }, true);
    if (r.manoeuvres) btn("Applica manovre", function () { V().calApply(); this.disabled = true; this.textContent = "Applicata"; }, true);
    btn("Chiudi", close);
    stepEl.appendChild(row); run = null;
  }
  function abort() { var c = V().st && V().st.cal; if (c) { clearInterval(c.tick); V().st.cal = null; } clearInterval(timer); run = null; close(); V().say && V().say("Calibrazione interrotta.", { flush: true }); }
  function close() { if (ov) ov.style.display = "none"; }

  // ---- the offer ----
  var offerEl = null;
  function minutesToStart() {
    var m = M(), r = m.cdRem ? m.cdRem() : NaN; if (fin(r) && r > 0) return r / 60;
    var ev = m.evActive ? m.evActive() : null; if (!ev || !ev.first_warning_local) return NaN;
    var d = new Date(), hm = String(ev.first_warning_local).split(":"); if (hm.length < 2) return NaN;
    if (!(ev.start_date <= today() && ev.end_date >= today())) return NaN;
    d.setHours(+hm[0], +hm[1], 0, 0); return (d.getTime() - Date.now()) / 60000;
  }
  function offer() {
    if (run || load("day", "") === today() || load("declined", "") === today()) return;
    var S = M().own ? M().own() : {}, mins = minutesToStart();
    if (!(S.sog >= 2) || !(S.tws >= 5) || !(mins >= 25)) return;
    var need = PHASES[0].minutes + PHASES[1].minutes + 3;
    save("declined", today());          // asked once a day: a yes starts it, a no or nothing leaves it
    var txt = "Calibriamo gli strumenti oggi? Mancano " + Math.round(mins) + " minuti alla partenza e ci sono " + Math.round(S.tws) + " nodi: servono circa " + need + " minuti.";
    if (V().say) V().say(txt);
    hideOffer();
    offerEl = el("div", "position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:9050;max-width:560px;width:calc(100% - 32px);background:var(--tile,#151a20);color:var(--fg,#e8edf2);border:1px solid var(--accent,#2f7de1);border-radius:14px;padding:14px 16px;font-family:Barlow,system-ui,sans-serif;font-size:17px;box-shadow:0 8px 30px rgba(0,0,0,.4)", "<b>NavigatorAI</b><div style='margin:6px 0 10px'>" + txt + "</div>");
    var yes = el("button", "font:inherit;padding:8px 16px;border-radius:8px;border:0;background:var(--accent,#2f7de1);color:#fff;margin-right:8px;cursor:pointer", "Sì, calibriamo");
    var no = el("button", "font:inherit;padding:8px 16px;border-radius:8px;border:1px solid var(--line,#444);background:none;color:inherit;cursor:pointer", "Non oggi");
    yes.onclick = function () { start("all"); }; no.onclick = hideOffer;
    offerEl.appendChild(yes); offerEl.appendChild(no); document.body.appendChild(offerEl);
  }
  function hideOffer() { if (offerEl) { offerEl.remove(); offerEl = null; } }
  setInterval(function () { try { offer(); } catch (e) {} }, 30000);

  window.MRCalRoutine = { start: start, offer: offer, minutesToStart: minutesToStart };
})();
