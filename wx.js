// MaxRace weather for any race area: 10 m wind from several models and the surface current, from Open-Meteo
// (open-meteo.com: free for non-commercial use, data CC BY 4.0, models by Météo-France, DWD, ECMWF, NOAA, ItaliaMeteo, UK Met Office...).
//   load({box: {s, w, n, e}, models: [...], hours}) -> Promise<{models: {name: field}, missing: [...], current: field|null}>
// A field has the shape grib.js builds (times, grid {ni, nj, lonW, latN, di, dj}, u[], v[] in m/s, rows north to south), so
// MRGrib.sample, the map's wind layer and the routing take it as they take a GRIB. Models that do not cover the area come back
// empty and are listed in `missing`. The current is in m/s, the direction it flows to (u east, v north).
(function (root) {
  "use strict";
  var MODELS = {
    arome: { om: "meteofrance_arome_france_hd", label: "AROME 1.3 km" },
    icon_d2: { om: "icon_d2", label: "ICON-D2 2 km" },
    icon_2i: { om: "italia_meteo_arpae_icon_2i", label: "ICON-2I 2 km" },
    icon_eu: { om: "icon_eu", label: "ICON-EU 7 km" },
    ukmo: { om: "ukmo_seamless", label: "UKMO" },
    ecmwf: { om: "ecmwf_ifs025", label: "ECMWF 25 km" },
    gfs: { om: "gfs_seamless", label: "GFS 25 km" },
  };
  var D2R = Math.PI / 180;
  function fin(v) { return typeof v === "number" && isFinite(v); }

  // a grid over the box with at most ~maxPts points (finer for small boxes, coarser for big ones)
  function gridOf(box, maxPts) {
    var latSpan = box.n - box.s, lonSpan = box.e - box.w, step = Math.sqrt(latSpan * lonSpan / (maxPts || 300));
    step = [0.02, 0.03, 0.05, 0.08, 0.1, 0.15, 0.2, 0.25, 0.5, 1].filter(function (x) { return x >= step; })[0] || 1;
    var ni = Math.max(2, Math.round(lonSpan / step) + 1), nj = Math.max(2, Math.round(latSpan / step) + 1);
    return { ni: ni, nj: nj, lonW: box.w, latN: box.n, di: lonSpan / (ni - 1), dj: latSpan / (nj - 1) };
  }
  function points(g) { var la = [], lo = []; for (var j = 0; j < g.nj; j++) for (var i = 0; i < g.ni; i++) { la.push((g.latN - j * g.dj).toFixed(4)); lo.push((g.lonW + i * g.di).toFixed(4)); } return { la: la, lo: lo }; }

  function getJSON(url) { return fetch(url).then(function (r) { if (!r.ok) return r.text().then(function (t) { throw new Error("Open-Meteo " + r.status + ": " + t.slice(0, 200)); }); return r.json(); }); }

  // the points in chunks (URL length), merged back in order
  function chunked(base, pts, per) {
    var calls = [];
    for (var k = 0; k < pts.la.length; k += per) calls.push(getJSON(base + "&latitude=" + pts.la.slice(k, k + per).join(",") + "&longitude=" + pts.lo.slice(k, k + per).join(",")).then(function (j) { return Array.isArray(j) ? j : [j]; }));
    return Promise.all(calls).then(function (parts) { return [].concat.apply([], parts); });
  }

  function field(g, locs, speedKey, dirKey, toward, scale) {
    var t = locs[0].hourly.time.map(function (s) { return Date.parse(s + "Z"); }), n = g.ni * g.nj, U = [], V = [], any = false;
    for (var k = 0; k < t.length; k++) {
      var u = new Float32Array(n), v = new Float32Array(n);
      for (var p = 0; p < n; p++) {
        var h = locs[p].hourly, sp = h[speedKey] ? h[speedKey][k] : null, dr = h[dirKey] ? h[dirKey][k] : null;
        if (!fin(sp) || !fin(dr)) { u[p] = NaN; v[p] = NaN; continue; }
        any = true; sp *= scale;
        var a = dr * D2R, s = toward ? 1 : -1;            // wind: the direction it comes FROM; current: where it goes TO
        u[p] = s * sp * Math.sin(a); v[p] = s * sp * Math.cos(a);
      }
      U.push(u); V.push(v);
    }
    return any ? { times: t, grid: g, u: U, v: V } : null;
  }

  function load(o) {
    var box = o.box, hours = o.hours || 72, names = (o.models || Object.keys(MODELS)).filter(function (m) { return MODELS[m]; });
    var g = gridOf(box, o.maxPoints || 300), pts = points(g);
    var wind = chunked("https://api.open-meteo.com/v1/forecast?hourly=wind_speed_10m,wind_direction_10m&wind_speed_unit=ms&timezone=GMT&forecast_hours=" + hours +
      "&models=" + names.map(function (m) { return MODELS[m].om; }).join(","), pts, 100);
    var cur = o.current === false ? Promise.resolve(null) : chunked("https://marine-api.open-meteo.com/v1/marine?hourly=ocean_current_velocity,ocean_current_direction&timezone=GMT&forecast_hours=" + hours, pts, 100).catch(function () { return null; });
    return Promise.all([wind, cur]).then(function (r) {
      var out = { models: {}, missing: [], grid: g, current: null, made: Date.now() };
      names.forEach(function (m) {
        var om = MODELS[m].om, f = field(g, r[0], "wind_speed_10m_" + om, "wind_direction_10m_" + om, false, 1);
        if (f) { f.label = MODELS[m].label; out.models[m] = f; } else out.missing.push(m);
      });
      if (r[1]) out.current = field(g, r[1], "ocean_current_velocity", "ocean_current_direction", true, 1 / 3.6);   // km/h -> m/s
      return out;
    });
  }

  var api = { load: load, MODELS: MODELS, gridOf: gridOf };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.MRWx = api;
})(this);
