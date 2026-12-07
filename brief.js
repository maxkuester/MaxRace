// MaxRace documents from NavigatorAI: a briefing (or any long answer) as a presentation, A4 landscape, one idea per page:
// a cover, then pages with big numbers, short points, a table, a chart of the wind per model. The same HTML is shown in the
// app, printed to PDF and shared (WhatsApp, mail, AirDrop...).
//   MRDoc.html(doc) -> a full HTML document
//   MRDoc.pdf(doc)  -> Promise<{file, url}> on the Mac app (the server prints it), else null
//   MRDoc.share(doc), MRDoc.open(doc)
// doc: {id, title, subtitle, made (ms), event, boat, slides: [{title, text, bullets[], numbers[{label, value, note}],
//       table {columns[], rows[[]]}, chart {kind, unit, label, times[], series[{name, values[]}]}, source}]}
(function () {
  "use strict";
  var COLORS = ["#2f7de1", "#e8612c", "#18a058", "#b44be1", "#d9a400", "#0fb5c9", "#7a8899", "#e0457b"];
  function esc(t) { return String(t == null ? "" : t).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function md(t) { return esc(t).replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>").replace(/\n/g, "<br>"); }
  function fin(v) { return typeof v === "number" && isFinite(v); }
  function hm(t) { var d = new Date(t); return ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2); }

  // a line chart: one line per model; directions are unwrapped around their mean so 350° and 10° sit together
  function chart(c) {
    var W = 900, H = 330, L = 54, R = 16, T = 14, B = 34, n = c.times.length;
    if (!n) return "";
    var ser = c.series.map(function (s) {
      var v = s.values.slice();
      if (c.kind === "wind_direction") {
        var sx = 0, sy = 0; v.forEach(function (x) { if (fin(x)) { sx += Math.sin(x * Math.PI / 180); sy += Math.cos(x * Math.PI / 180); } });
        var m = Math.atan2(sx, sy) * 180 / Math.PI;
        v = v.map(function (x) { return fin(x) ? m + (((x - m) % 360) + 540) % 360 - 180 : null; });
      }
      return { name: s.name, v: v };
    });
    var all = []; ser.forEach(function (s) { s.v.forEach(function (x) { if (fin(x)) all.push(x); }); });
    if (!all.length) return "";
    var lo = Math.min.apply(null, all), hi = Math.max.apply(null, all), pad = Math.max(1, (hi - lo) * 0.12);
    lo = c.kind === "wind_direction" ? lo - pad : Math.max(0, lo - pad); hi += pad;
    var step = [1, 2, 5, 10, 20, 30, 45, 90].filter(function (s) { return (hi - lo) / s <= 7; })[0] || 90;
    var x = function (i) { return L + (W - L - R) * (n === 1 ? 0.5 : i / (n - 1)); }, y = function (v) { return T + (H - T - B) * (1 - (v - lo) / (hi - lo)); };
    var g = "";
    for (var v = Math.ceil(lo / step) * step; v <= hi; v += step) {
      var lab = c.kind === "wind_direction" ? ("00" + Math.round(((v % 360) + 360) % 360)).slice(-3) + "°" : v;
      g += "<line x1='" + L + "' x2='" + (W - R) + "' y1='" + y(v) + "' y2='" + y(v) + "' stroke='#e3e8ee'/><text x='" + (L - 8) + "' y='" + (y(v) + 4) + "' text-anchor='end'>" + lab + "</text>";
    }
    var every = Math.max(1, Math.ceil(n / 9));
    c.times.forEach(function (t, i) { if (i % every === 0) g += "<text x='" + x(i) + "' y='" + (H - 10) + "' text-anchor='middle'>" + hm(t) + "</text>"; });
    ser.forEach(function (s, k) {
      var d = "", pen = false;
      s.v.forEach(function (val, i) { if (fin(val)) { d += (pen ? "L" : "M") + x(i).toFixed(1) + " " + y(val).toFixed(1); pen = true; } else pen = false; });
      g += "<path d='" + d + "' fill='none' stroke='" + COLORS[k % COLORS.length] + "' stroke-width='3' stroke-linejoin='round' stroke-linecap='round'/>";
    });
    var leg = ser.map(function (s, k) { return "<span><i style='background:" + COLORS[k % COLORS.length] + "'></i>" + esc(s.name) + "</span>"; }).join("");
    return "<div class='chart'><div class='clab'>" + esc(c.label || "") + (c.unit ? " <small>(" + esc(c.unit) + ")</small>" : "") + "</div>" +
      "<svg viewBox='0 0 " + W + " " + H + "' preserveAspectRatio='none'>" + g + "</svg><div class='leg'>" + leg + "</div></div>";
  }

  function slide(s, i, total, doc) {
    var body = "";
    if (s.numbers && s.numbers.length) body += "<div class='nums'>" + s.numbers.slice(0, 4).map(function (n) {
      return "<div class='num'><div class='nl'>" + esc(n.label) + "</div><div class='nv'>" + esc(n.value) + "</div>" + (n.note ? "<div class='nn'>" + esc(n.note) + "</div>" : "") + "</div>"; }).join("") + "</div>";
    var side = "";
    if (s.text) side += "<p class='txt'>" + md(s.text) + "</p>";
    if (s.bullets && s.bullets.length) side += "<ul>" + s.bullets.slice(0, 6).map(function (b) { return "<li>" + md(b) + "</li>"; }).join("") + "</ul>";
    var big = "";
    if (s.chart && s.chart.times) big += chart(s.chart);
    if (s.table && s.table.columns) big += "<table><tr>" + s.table.columns.map(function (c) { return "<th>" + esc(c) + "</th>"; }).join("") + "</tr>" +
      (s.table.rows || []).slice(0, 10).map(function (r) { return "<tr>" + r.map(function (c) { return "<td>" + md(c) + "</td>"; }).join("") + "</tr>"; }).join("") + "</table>";
    body += big && side ? "<div class='two'><div class='side'>" + side + "</div><div class='big'>" + big + "</div></div>" : side + big;
    return "<section class='page'><header><h2>" + esc(s.title) + "</h2><span>" + esc(doc.title) + "</span></header><div class='body'>" + body + "</div>" +
      "<footer><span>" + (s.source ? "Fonte: " + esc(s.source) : "") + "</span><span>NavigatorAI · MaxRace · " + (i + 2) + "/" + (total + 1) + "</span></footer></section>";
  }

  function html(doc) {
    var d = new Date(doc.made || Date.now()), when = d.toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "long", year: "numeric" }) + ", " + hm(d);
    var css = "@page{size:A4 landscape;margin:0}*{box-sizing:border-box}html,body{margin:0;background:#dfe5ec;font-family:'Barlow','Helvetica Neue',Arial,sans-serif;color:#13202e;-webkit-print-color-adjust:exact;print-color-adjust:exact}" +
      ".page{width:297mm;height:210mm;background:#fff;margin:10mm auto;position:relative;overflow:hidden;display:flex;flex-direction:column;page-break-after:always;break-after:page;box-shadow:0 4px 18px rgba(0,0,0,.15)}" +
      "@media print{html,body{background:#fff}.page{margin:0;box-shadow:none}}" +
      ".cover{background:linear-gradient(135deg,#0b2a4a 0%,#123e6b 60%,#1f5b96 100%);color:#fff;justify-content:center;padding:0 22mm}" +
      ".cover .k{font-size:15pt;letter-spacing:.18em;text-transform:uppercase;opacity:.75}.cover h1{font-size:40pt;line-height:1.05;margin:6mm 0 4mm;font-weight:800}" +
      ".cover .sub{font-size:18pt;opacity:.9}.cover .meta{position:absolute;left:22mm;bottom:16mm;font-size:12pt;opacity:.8;line-height:1.6}.cover .wave{position:absolute;right:-30mm;bottom:-40mm;width:180mm;height:180mm;border-radius:50%;border:14mm solid rgba(255,255,255,.06)}" +
      "header{display:flex;align-items:baseline;justify-content:space-between;padding:11mm 16mm 4mm;border-bottom:1.2mm solid #2f7de1}header h2{margin:0;font-size:24pt;font-weight:800;color:#0b2a4a}header span{font-size:10pt;color:#7a8899}" +
      ".body{flex:1;padding:7mm 16mm 4mm;display:flex;flex-direction:column;gap:6mm;min-height:0}" +
      ".nums{display:flex;gap:5mm}.num{flex:1;background:#f1f5f9;border-radius:4mm;padding:4mm 5mm;border-left:2mm solid #2f7de1}.nl{font-size:10pt;text-transform:uppercase;letter-spacing:.08em;color:#5b6b7c}.nv{font-size:26pt;font-weight:800;color:#0b2a4a;line-height:1.15}.nn{font-size:10pt;color:#5b6b7c}" +
      ".txt{font-size:14pt;line-height:1.45;margin:0}ul{margin:0;padding-left:6mm;font-size:14pt;line-height:1.5}li{margin-bottom:2mm}li::marker{color:#2f7de1}" +
      ".two{display:flex;gap:8mm;flex:1;min-height:0}.side{flex:0 0 36%}.big{flex:1;min-width:0;display:flex;flex-direction:column;gap:4mm}" +
      ".chart{flex:1;display:flex;flex-direction:column;min-height:60mm}.chart svg{width:100%;flex:1;font-size:13px;fill:#5b6b7c}.clab{font-weight:700;font-size:12pt;margin-bottom:1mm}.clab small{font-weight:400;color:#7a8899}" +
      ".leg{display:flex;flex-wrap:wrap;gap:4mm;font-size:10pt;margin-top:1mm}.leg i{display:inline-block;width:6mm;height:1.6mm;border-radius:1mm;margin-right:1.5mm;vertical-align:middle}" +
      "table{border-collapse:collapse;width:100%;font-size:12pt}th{background:#0b2a4a;color:#fff;text-align:left;padding:2.2mm 3mm;font-weight:600}td{padding:2mm 3mm;border-bottom:.3mm solid #dfe5ec}tr:nth-child(odd) td{background:#f7f9fb}" +
      "footer{display:flex;justify-content:space-between;padding:3mm 16mm 6mm;font-size:9pt;color:#7a8899}";
    var cover = "<section class='page cover'><div class='wave'></div><div class='k'>NavigatorAI · briefing</div><h1>" + esc(doc.title) + "</h1>" +
      (doc.subtitle ? "<div class='sub'>" + esc(doc.subtitle) + "</div>" : "") +
      "<div class='meta'>" + esc(when) + (doc.event ? "<br>" + esc(doc.event) : "") + (doc.boat ? "<br>" + esc(doc.boat) : "") + "</div></section>";
    var pages = (doc.slides || []).map(function (s, i) { return slide(s, i, doc.slides.length, doc); }).join("");
    return "<!DOCTYPE html><html lang='it'><head><meta charset='utf-8'><title>" + esc(doc.title) + "</title><style>" + css + "</style></head><body>" + cover + pages + "</body></html>";
  }

  function fileName(doc) {
    var d = new Date(doc.made || Date.now());
    return (d.toISOString().slice(0, 10) + " " + String(doc.title || "Briefing")).replace(/[\\/:*?"<>|\x00-\x1f]+/g, "").slice(0, 90);
  }
  var LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname) && /^http/.test(location.protocol);
  var NATIVE = function () { return window.MRT && window.MRT.native; };
  // the Mac app prints the PDF (Documents/MaxRace/Briefings); null where there is no printer behind the page
  function pdf(doc) {
    if (!LOCAL) return Promise.resolve(null);
    return fetch("/doc-pdf", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: fileName(doc), html: html(doc) }) })
      .then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; });
  }
  function printWin(doc) {
    var w = window.open("", "_blank"); if (!w) return false;
    w.document.open(); w.document.write(html(doc)); w.document.close(); setTimeout(function () { try { w.focus(); w.print(); } catch (e) {} }, 400); return true;
  }
  // share: the phone's share sheet (native app), the Mac's share menu (Mail, Messages, WhatsApp, AirDrop), else print to PDF
  function share(doc) {
    if (NATIVE()) { window.MRT.nat({ cmd: "pdfShare", name: fileName(doc) + ".pdf", html: html(doc) }); return Promise.resolve("native"); }
    return pdf(doc).then(function (p) {
      if (p && p.file) return fetch("/share", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ file: p.file }) }).then(function (r) { return r.ok ? "mac" : "saved"; });
      return printWin(doc) ? "print" : "blocked";
    });
  }
  function openPdf(doc) {
    return pdf(doc).then(function (p) {
      if (p && p.file) return fetch("/open-file", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ file: p.file }) }).then(function () { return "mac"; });
      if (NATIVE()) { window.MRT.nat({ cmd: "pdfShare", name: fileName(doc) + ".pdf", html: html(doc) }); return "native"; }
      return printWin(doc) ? "print" : "blocked";
    });
  }
  window.MRDoc = { html: html, pdf: pdf, share: share, openPdf: openPdf, fileName: fileName };
})();
