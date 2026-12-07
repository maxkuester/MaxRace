// MaxRace charts for any race area: a "chart pack" is the coast, the land, the depth and the hazards of one box, built
// from open data and kept on the device. Used by the map (land, depth bands, water too shallow for the boat), the routing
// and the voice. Not for navigation.
//   coast:   OpenStreetMap natural=coastline (Overpass), © OpenStreetMap contributors, ODbL
//   land:    polygons assembled from the coastline (OSM draws coastlines with the land on the left)
//   depth:   EMODnet Bathymetry DTM (about 115 m, European seas), CC BY 4.0; elsewhere NOAA ETOPO 2022 (15", about 450 m)
//   hazards: OpenSeaMap seamarks (rocks, wrecks, obstructions, reefs), © OpenStreetMap contributors, ODbL
// Pack: {id, box {s,w,n,e}, made, depth {lat0, lon0, step, rows, cols, rle, src}, coast [[lat,lon]...][], land [[lat,lon]...][],
//        hazards [[lat, lon, kind, water level, depth, name]], attrib}
// This file runs in the browser (decode, land assembly helpers) and in Node (build(), used by server.js).
(function (root) {
  "use strict";
  var fin = function (v) { return typeof v === "number" && isFinite(v); };

  // ---- the depth grid: half metres 0..60, 61 = 30.5 m or deeper, 255 = land; rows from the north edge; run-length (value, count<=255) in base64
  function rleEncode(u8) {
    var out = [];
    for (var i = 0; i < u8.length;) { var v = u8[i], n = 1; while (i + n < u8.length && u8[i + n] === v && n < 255) n++; out.push(v, n); i += n; }
    return typeof Buffer !== "undefined" ? Buffer.from(out).toString("base64") : btoa(String.fromCharCode.apply(null, out));
  }
  function rleDecode(b64, size) {
    var bin = atob(b64), g = new Uint8Array(size), k = 0;
    for (var i = 0; i + 1 < bin.length; i += 2) { var v = bin.charCodeAt(i), n = bin.charCodeAt(i + 1); g.fill(v, k, k + n); k += n; }
    return g;
  }
  function depthCode(m) { return m == null ? 255 : m <= 0 ? 255 : Math.min(61, Math.round(m * 2)); }   // m: metres of water, <= 0 land

  // ---- Douglas-Peucker on [lat, lon] in metres
  function simplify(pts, tolM) {
    if (pts.length < 3) return pts;
    var k = 111120 * Math.cos(pts[0][0] * Math.PI / 180), keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
    var st = [[0, pts.length - 1]];
    while (st.length) {
      var se = st.pop(), a = pts[se[0]], b = pts[se[1]], ax = a[1] * k, ay = a[0] * 111120, bx = b[1] * k - ax, by = b[0] * 111120 - ay, L = bx * bx + by * by, best = 0, bi = -1;
      for (var i = se[0] + 1; i < se[1]; i++) {
        var px = pts[i][1] * k - ax, py = pts[i][0] * 111120 - ay, t = L ? Math.max(0, Math.min(1, (px * bx + py * by) / L)) : 0, dx = px - t * bx, dy = py - t * by, dd = dx * dx + dy * dy;
        if (dd > best) { best = dd; bi = i; }
      }
      if (bi > 0 && best > tolM * tolM) { keep[bi] = 1; st.push([se[0], bi], [bi, se[1]]); }
    }
    return pts.filter(function (p, i) { return keep[i]; });
  }

  // ---- land polygons from coastline ways (land on the left), closed along the box edge, counter-clockwise
  function chains(ways) {
    var key = function (p) { return p[0].toFixed(7) + "," + p[1].toFixed(7); }, byStart = {}, used = [], out = [];
    ways.forEach(function (w, i) { if (w.length > 1) byStart[key(w[0])] = i; });
    ways.forEach(function (w, i) {
      if (used[i] || w.length < 2) return;
      // walk back to the start of this chain
      var first = i, guard = 0, byEnd = null;
      if (!byEnd) { byEnd = {}; ways.forEach(function (x, j) { if (x.length > 1) byEnd[key(x[x.length - 1])] = j; }); }
      while (guard++ < ways.length) { var pj = byEnd[key(ways[first][0])]; if (pj == null || pj === i || used[pj]) break; first = pj; }
      var c = [], j = first;
      while (j != null && !used[j]) { used[j] = true; var w2 = ways[j]; c = c.length ? c.concat(w2.slice(1)) : w2.slice(); j = byStart[key(w2[w2.length - 1])]; }
      out.push(c);
    });
    return out;
  }
  function inBox(p, b) { return p[0] >= b.s && p[0] <= b.n && p[1] >= b.w && p[1] <= b.e; }
  // position along the box edge, counter-clockwise from the south-west corner: south 0..1, east 1..2, north 2..3, west 3..4
  function perim(p, b) {
    var eps = 1e-9;
    if (Math.abs(p[0] - b.s) < eps) return (p[1] - b.w) / (b.e - b.w);
    if (Math.abs(p[1] - b.e) < eps) return 1 + (p[0] - b.s) / (b.n - b.s);
    if (Math.abs(p[0] - b.n) < eps) return 2 + (b.e - p[1]) / (b.e - b.w);
    return 3 + (b.n - p[0]) / (b.n - b.s);
  }
  function corner(i, b) { return [[b.s, b.w], [b.s, b.e], [b.n, b.e], [b.n, b.w]][i % 4]; }
  function cross(a, c, b) {   // where segment a->c crosses the box edge (a inside, c outside or the reverse)
    var t = 1;
    [["s", 0], ["n", 0], ["w", 1], ["e", 1]].forEach(function (q) {
      var v = b[q[0]], i = q[1], d = c[i] - a[i]; if (!d) return; var u = (v - a[i]) / d;
      if (u >= 0 && u <= 1) { var o = a[1 - i] + u * (c[1 - i] - a[1 - i]); if (o >= (i ? b.s : b.w) - 1e-12 && o <= (i ? b.n : b.e) + 1e-12 && u < t) t = u; }
    });
    var p = [a[0] + t * (c[0] - a[0]), a[1] + t * (c[1] - a[1])];
    p[0] = Math.max(b.s, Math.min(b.n, p[0])); p[1] = Math.max(b.w, Math.min(b.e, p[1])); return p;
  }
  function snap(p, b) {   // a chain end inside the box (data cut short): to the nearest edge
    var d = [p[0] - b.s, b.e - p[1], b.n - p[0], p[1] - b.w], m = d.indexOf(Math.min.apply(null, d));
    return m === 0 ? [b.s, p[1]] : m === 1 ? [p[0], b.e] : m === 2 ? [b.n, p[1]] : [p[0], b.w];
  }
  // landAt(lat, lon): true/false/null, for a box with no coastline in it (all land or all sea)
  function assembleLand(ways, b, landAt) {
    var rings = [], pieces = [];
    chains(ways).forEach(function (c) {
      var closed = c.length > 3 && c[0][0] === c[c.length - 1][0] && c[0][1] === c[c.length - 1][1];
      if (closed && c.every(function (p) { return inBox(p, b); })) { rings.push(c); return; }
      // the parts inside the box, each from an entry point on the edge to an exit point on the edge
      var cur = null;
      for (var i = 0; i < c.length; i++) {
        var p = c[i], ins = inBox(p, b);
        if (ins && !cur) cur = [i ? cross(p, c[i - 1], b) : snap(p, b), p];
        else if (ins) cur.push(p);
        else if (cur) { cur.push(cross(c[i - 1], p, b)); pieces.push(cur); cur = null; }
      }
      if (cur) { cur.push(snap(cur[cur.length - 1], b)); pieces.push(cur); }
    });
    if (!pieces.length) {
      var mid = landAt ? landAt((b.s + b.n) / 2, (b.w + b.e) / 2) : null;
      if (mid && !rings.length) rings.push([corner(0, b), corner(1, b), corner(2, b), corner(3, b), corner(0, b)]);
      return rings;
    }
    pieces.forEach(function (q) { q.tin = perim(q[0], b); q.tout = perim(q[q.length - 1], b); });
    var done = [];
    pieces.forEach(function (start, si) {
      if (done[si]) return;
      var ring = [], cur = start, ci = si, guard = 0;
      while (guard++ < pieces.length + 2) {
        done[ci] = true; ring = ring.concat(cur);
        // from this exit, counter-clockwise along the edge to the next entry
        var t = cur.tout, best = null, bd = 9;
        pieces.forEach(function (q, qi) { var d = ((q.tin - t) % 4 + 4) % 4; if (d < bd && (!done[qi] || qi === si)) { bd = d; best = qi; } });
        if (best == null) break;
        for (var cI = Math.floor(t) + 1; cI <= Math.floor(t + bd); cI++) ring.push(corner(cI, b));   // corners passed on the way
        if (best === si) break;
        cur = pieces[best]; ci = best;
      }
      ring.push(ring[0]); rings.push(ring);
    });
    return rings;
  }

  // ---- Node: build a pack (fetches; used by server.js)
  async function build(box, opt) {
    opt = opt || {};
    const log = opt.log || (() => {}), UA = { "User-Agent": "MaxRace/1.0 (sailing race tool; charts)" };
    const pad = 0.08, fb = { s: box.s - pad, w: box.w - pad, n: box.n + pad, e: box.e + pad };
    async function overpass(q) {
      const eps = ["https://overpass-api.de/api/interpreter", "https://overpass.kumi.systems/api/interpreter", "https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter"];
      let last = "";
      for (let k = 0; k < 4; k++) {
        const ep = eps[k % eps.length];
        try {
          const r = await fetch(ep, { method: "POST", headers: Object.assign({ "Content-Type": "application/x-www-form-urlencoded" }, UA), body: "data=" + encodeURIComponent(q), signal: AbortSignal.timeout(150000) });
          const txt = await r.text();
          if (r.ok && txt.trim().charAt(0) === "{") return JSON.parse(txt);
          last = ep + " HTTP " + r.status + (r.ok ? " (error page)" : "");
        } catch (e) { last = ep + " " + e.message; }
        await new Promise((ok) => setTimeout(ok, 1500 * (k + 1)));
      }
      throw new Error("Overpass: " + last);
    }
    // depth: EMODnet GeoTIFF (Europe), else NOAA ETOPO
    async function depthEmodnet() {
      const step = Math.max(1 / 960, Math.max(box.n - box.s, box.e - box.w) / 1100);
      const u = "https://ows.emodnet-bathymetry.eu/wcs?service=WCS&version=1.0.0&request=GetCoverage&coverage=emodnet:mean&crs=EPSG:4326&format=GeoTIFF" +
        "&bbox=" + [box.w, box.s, box.e, box.n].join(",") + "&resx=" + step + "&resy=" + step;
      const r = await fetch(u, { headers: UA, signal: AbortSignal.timeout(120000) });
      if (!r.ok) throw new Error("EMODnet HTTP " + r.status);
      const t = readTiff(Buffer.from(await r.arrayBuffer()));
      const g = new Uint8Array(t.w * t.h); let sea = 0;
      for (let i = 0; i < g.length; i++) { const v = t.data[i]; const ok = fin(v) && v > -12000 && v < 9000; g[i] = ok ? depthCode(-v) : 255; if (ok && v < 0) sea++; }
      if (sea < g.length * 0.01) throw new Error("EMODnet: no sea here");
      return { lat0: box.n, lon0: box.w, step: (box.n - box.s) / t.h, stepLon: (box.e - box.w) / t.w, rows: t.h, cols: t.w, rle: rleEncode(g), src: "EMODnet Bathymetry DTM, CC BY 4.0" };
    }
    async function depthEtopo() {
      const step = 1 / 240;   // 15 arc-seconds
      const u = "https://coastwatch.pfeg.noaa.gov/erddap/griddap/ETOPO_2022_v1_15s.csv?z%5B(" + box.s + "):(" + box.n + ")%5D%5B(" + box.w + "):(" + box.e + ")%5D";
      const r = await fetch(u, { headers: UA, signal: AbortSignal.timeout(180000) });
      if (!r.ok) throw new Error("ETOPO HTTP " + r.status);
      const lines = (await r.text()).split("\n").slice(2).filter(Boolean), pts = lines.map((l) => l.split(",").map(Number));
      const lats = [...new Set(pts.map((p) => p[0]))].sort((a, b) => b - a), lons = [...new Set(pts.map((p) => p[1]))].sort((a, b) => a - b);
      const ri = new Map(lats.map((v, i) => [v, i])), cj = new Map(lons.map((v, i) => [v, i])), g = new Uint8Array(lats.length * lons.length).fill(255);
      pts.forEach((p) => { g[ri.get(p[0]) * lons.length + cj.get(p[1])] = depthCode(-p[2]); });
      return { lat0: lats[0] + step / 2, lon0: lons[0] - step / 2, step, rows: lats.length, cols: lons.length, rle: rleEncode(g), src: "NOAA ETOPO 2022 (15\"), public domain" };
    }
    let depth = null;
    try { depth = await depthEmodnet(); log("depth EMODnet " + depth.cols + "x" + depth.rows); }
    catch (e) { log(e.message + " -> ETOPO"); try { depth = await depthEtopo(); log("depth ETOPO " + depth.cols + "x" + depth.rows); } catch (e2) { log("no depth: " + e2.message); } }
    // coast and hazards in one Overpass call
    const bb = [fb.s, fb.w, fb.n, fb.e].join(",");
    // the coast is needed; the hazards are a plus (a failure leaves them out)
    const j = await overpass("[out:json][timeout:120];way[natural=coastline](" + bb + ");out geom;");
    let jh = { elements: [] };
    try { jh = await overpass("[out:json][timeout:60];(node[\"seamark:type\"=rock](" + bb + ");node[\"seamark:type\"=wreck](" + bb + ");node[\"seamark:type\"=obstruction](" + bb + ");nwr[\"seamark:type\"=reef](" + bb + "););out center tags;"); }
    catch (e) { log("hazards: " + e.message); }
    let jw = { elements: [] };
    try { jw = await overpass("[out:json][timeout:40];(node[\"contact:webcam\"](" + bb + ");node[webcam](" + bb + "););out tags;"); } catch (e) { log("webcams: " + e.message); }
    const webcams = (jw.elements || []).map((el) => { const t = el.tags || {}, url = t["contact:webcam"] || t.webcam; return url && /^https?:/.test(url) ? { lat: el.lat, lon: el.lon, name: t.name || "Webcam", page: url, src: "OpenStreetMap" } : null; }).filter(Boolean);
    const ways = [], hazards = [];
    (j.elements || []).concat(jh.elements || []).forEach((el) => {
      const tg = el.tags || {};
      if (tg.natural === "coastline" && el.geometry) { ways.push(el.geometry.map((g) => [g.lat, g.lon])); return; }
      const ty = tg["seamark:type"]; if (!ty) return;
      let la = el.lat != null ? el.lat : el.center && el.center.lat, lo = el.lon != null ? el.lon : el.center && el.center.lon; if (!fin(la) && el.geometry && el.geometry.length) { la = el.geometry.reduce((s, g) => s + g.lat, 0) / el.geometry.length; lo = el.geometry.reduce((s, g) => s + g.lon, 0) / el.geometry.length; }
      if (!fin(la) || !inBox([la, lo], box)) return;
      hazards.push([+la.toFixed(5), +lo.toFixed(5), { rock: "r", wreck: "w", obstruction: "o", reef: "f" }[ty], tg["seamark:" + ty + ":water_level"] || "", tg["seamark:" + ty + ":value_of_sounding"] || tg.depth || "", tg.name || tg["seamark:name"] || ""]);
    });
    // land: assembled from the full ways, then simplified (about 8 m)
    const g = depth ? rleDecodeNode(depth.rle, depth.rows * depth.cols) : null;
    const landAt = (la, lo) => { if (!g) return null; const r = Math.floor((depth.lat0 - la) / depth.step), c = Math.floor((lo - depth.lon0) / (depth.stepLon || depth.step)); return r >= 0 && c >= 0 && r < depth.rows && c < depth.cols ? g[r * depth.cols + c] === 255 : null; };
    const land = assembleLand(ways, box, landAt).map((r) => simplify(r, 8).map((p) => [+p[0].toFixed(5), +p[1].toFixed(5)])).filter((r) => r.length > 3);
    const coast = chains(ways).map((c) => simplify(c, 6).map((p) => [+p[0].toFixed(5), +p[1].toFixed(5)]));
    log("coast " + ways.length + " ways, land " + land.length + " polygons, hazards " + hazards.length);
    return { id: opt.id, box, made: Date.now(), depth, coast, land, hazards, webcams, attrib: "Costa e pericoli © OpenStreetMap · fondale © " + (depth ? depth.src.split(",")[0] : "—") + " · non per navigazione" };
  }
  function rleDecodeNode(b64, size) { const bin = Buffer.from(b64, "base64"), g = new Uint8Array(size); let k = 0; for (let i = 0; i + 1 < bin.length; i += 2) { g.fill(bin[i], k, k + bin[i + 1]); k += bin[i + 1]; } return g; }
  // a minimal GeoTIFF reader: one band, uncompressed strips or tiles, float32/int16/int32, either byte order
  function readTiff(buf) {
    const le = buf.toString("latin1", 0, 2) === "II", u16 = (o) => le ? buf.readUInt16LE(o) : buf.readUInt16BE(o), u32 = (o) => le ? buf.readUInt32LE(o) : buf.readUInt32BE(o);
    const ifd = u32(4), n = u16(ifd), tags = {};
    for (let i = 0; i < n; i++) {
      const o = ifd + 2 + i * 12, tag = u16(o), type = u16(o + 2), cnt = u32(o + 4), sz = { 3: 2, 4: 4, 16: 8 }[type] || 4;
      const at = cnt * sz <= 4 ? o + 8 : u32(o + 8), vals = [];
      for (let k = 0; k < Math.min(cnt, 1e6); k++) vals.push(type === 3 ? u16(at + k * 2) : u32(at + k * 4));
      tags[tag] = vals;
    }
    const w = tags[256][0], h = tags[257][0], bits = (tags[258] || [32])[0], comp = (tags[259] || [1])[0], fmt = (tags[339] || [1])[0];
    if (comp !== 1) throw new Error("GeoTIFF compressed (" + comp + ")");
    const rd = (o) => bits === 32 ? (fmt === 3 ? (le ? buf.readFloatLE(o) : buf.readFloatBE(o)) : (le ? buf.readInt32LE(o) : buf.readInt32BE(o))) : bits === 16 ? (le ? buf.readInt16LE(o) : buf.readInt16BE(o)) : NaN;
    const B = bits / 8, data = new Float32Array(w * h);
    if (tags[273]) {   // strips
      const offs = tags[273], rps = (tags[278] || [h])[0]; let row = 0;
      offs.forEach((off) => { for (let r = 0; r < rps && row < h; r++, row++) for (let c = 0; c < w; c++) data[row * w + c] = rd(off + (r * w + c) * B); });
    } else {   // tiles
      const tw = tags[322][0], th = tags[323][0], offs = tags[324], across = Math.ceil(w / tw);
      offs.forEach((off, ti) => { const ty = Math.floor(ti / across) * th, tx = (ti % across) * tw;
        for (let r = 0; r < th; r++) for (let c = 0; c < tw; c++) { const y = ty + r, x = tx + c; if (y < h && x < w) data[y * w + x] = rd(off + (r * tw + c) * B); } });
    }
    return { w, h, data };
  }

  var api = { rleEncode: rleEncode, rleDecode: rleDecode, simplify: simplify, chains: chains, assembleLand: assembleLand, build: build, readTiff: readTiff };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.MRChart = api;
})(this);
