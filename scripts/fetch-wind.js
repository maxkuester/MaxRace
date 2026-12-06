#!/usr/bin/env node
// MaxRace wind forecasts for the race area: the latest run of each model, 10 m wind only, cut to a box, written as a small
// GRIB2 file (simple packing, 0.1 m/s) that MaxRace (and qtVlm, OpenCPN...) can open.
//
//   node scripts/fetch-wind.js [--out=wind] [--box=43.5,7.3,44.7,10.3] [--models=arome] [--force]
//
// Models (open data, free to reuse with attribution):
//   arome  Meteo-France AROME 0.01 deg (about 1.3 km), runs every 3 h, up to 51 h. Licence Ouverte 2.0 (Etalab).
//          The files on data.gouv.fr cover all of France (about 23 MB an hour); only the 10 m wind messages are read,
//          with HTTP range requests (about 7.5 MB an hour instead of 23).
//   ecmwf  ECMWF IFS 0.25 deg open data, 00/06/12/18 UTC, to 144 h (90 h at 06/18), every 3 h. CC BY 4.0.
//   gfs    NOAA GFS 0.25 deg, every 6 h, hourly to 48 h then 3-hourly to 120 h. Public domain.
// Output in --out: wind-<model>.grb2 and wind-<model>.json {model, run, made, hours, box, source}. A run already
// written is skipped unless --force.
"use strict";
const fs = require("fs");
const path = require("path");
const G = require("../grib.js");

const arg = (k, d) => { const a = process.argv.find((x) => x.startsWith("--" + k + "=")); return a ? a.split("=")[1] : d; };
const OUT = path.resolve(arg("out", "wind"));
const BOX = arg("box", "43.5,7.3,44.7,10.3").split(",").map(Number);   // south, west, north, east
const MODELS = arg("models", "arome,ecmwf,gfs").split(",");
const FORCE = process.argv.includes("--force");
const UA = { "User-Agent": "MaxRace-wind/1.0 (sailing race tool)" };

async function get(url, range) {
  for (let t = 0; t < 4; t++) {
    try {
      const r = await fetch(url, { headers: Object.assign({}, UA, range ? { Range: "bytes=" + range[0] + "-" + range[1] } : {}) });
      if (!r.ok && r.status !== 206) throw new Error("HTTP " + r.status);
      return { buf: new Uint8Array(await r.arrayBuffer()), size: +((r.headers.get("content-range") || "").split("/")[1] || r.headers.get("content-length")) };
    } catch (e) { if (t === 3) throw new Error(url + ": " + e.message); await new Promise((ok) => setTimeout(ok, 2000 * (t + 1))); }
  }
}
const u32 = (b, o) => b[o] * 16777216 + b[o + 1] * 65536 + b[o + 2] * 256 + b[o + 3];

// the 10 m wind messages of one GRIB2 file, read message by message with range requests
async function windMessages(url) {
  const out = []; let off = 0, size = Infinity;
  while (off < size) {
    const h = await get(url, [off, off + 4095]); size = h.size; const b = h.buf;
    if (!(b[0] === 0x47 && b[1] === 0x52 && b[2] === 0x49 && b[3] === 0x42)) throw new Error("no GRIB message at byte " + off);
    const len = u32(b, 8) * 4294967296 + u32(b, 12); let p = 16, wind = false;
    while (p + 5 <= b.length && p < len) {
      const sl = u32(b, p), sn = b[p + 4];
      if (sn === 4) { const cat = b[p + 9], num = b[p + 10], st = b[p + 22], sv = u32(b, p + 24); wind = b[6] === 0 && cat === 2 && (num === 2 || num === 3) && st === 103 && sv === 10; break; }
      if (sn >= 5) break;
      p += sl;
    }
    if (wind) out.push((await get(url, [off, off + len - 1])).buf);
    off += len;
  }
  return out;
}

// ---- GRIB2 writer: regular lat/lon grid (3.0), forecast at a height (4.0), simple packing (5.0) ----
function sm(v, n) { const neg = v < 0, a = Math.abs(Math.round(v)), b = []; for (let i = n - 1; i >= 0; i--) b.push(Math.floor(a / Math.pow(256, i)) % 256); if (neg) b[0] |= 0x80; return b; }
function be(v, n) { const b = []; for (let i = n - 1; i >= 0; i--) b.push(Math.floor(v / Math.pow(256, i)) % 256); return b; }
function f32(v) { const d = new DataView(new ArrayBuffer(4)); d.setFloat32(0, v); return [d.getUint8(0), d.getUint8(1), d.getUint8(2), d.getUint8(3)]; }
function sec(num, body) { return be(5 + body.length, 4).concat([num], body); }
function grib2(f) {   // f: {ref (ms), fh (h), param "u10"|"v10", ni, nj, la1, lo1, di, dj, values (north to south rows)}
  const d = new Date(f.ref), n = f.ni * f.nj, D = 1;
  const q = new Int32Array(n); let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < n; i++) { const v = Number.isFinite(f.values[i]) ? Math.round(f.values[i] * 10) : 0; q[i] = v; if (v < lo) lo = v; if (v > hi) hi = v; }
  const nb = Math.max(1, Math.ceil(Math.log2(hi - lo + 1)));
  const bytes = new Uint8Array(Math.ceil(n * nb / 8)); let bit = 0;
  for (let i = 0; i < n; i++) { const x = q[i] - lo; for (let k = nb - 1; k >= 0; k--, bit++) if ((x >> k) & 1) bytes[bit >> 3] |= 0x80 >> (bit & 7); }
  const la2 = f.la1 - (f.nj - 1) * f.dj, lo2 = f.lo1 + (f.ni - 1) * f.di, mic = (x) => Math.round(x * 1e6);
  const s1 = sec(1, [].concat(be(85, 2), be(0, 2), [2, 0, 1], be(d.getUTCFullYear(), 2), [d.getUTCMonth() + 1, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), 0, 1]));
  const s3 = sec(3, [].concat([0], be(n, 4), [0, 0], be(0, 2), [6, 0], be(0, 4), [0], be(0, 4), [0], be(0, 4), be(f.ni, 4), be(f.nj, 4), be(0, 4), be(0xffffffff, 4),
    sm(mic(f.la1), 4), sm(mic(f.lo1), 4), [48], sm(mic(la2), 4), sm(mic(lo2), 4), be(mic(f.di), 4), be(mic(f.dj), 4), [0]));
  const s4 = sec(4, [].concat(be(0, 2), be(0, 2), [2, f.param === "u10" ? 2 : 3, 2, 0, 0], be(0, 2), [0, 1], be(f.fh, 4), [103, 0], be(10, 4), [255, 0], be(0, 4)));
  const s5 = sec(5, [].concat(be(n, 4), be(0, 2), f32(lo), sm(0, 2), sm(D, 2), [nb, 0]));
  const s6 = sec(6, [255]);
  const s7 = be(5 + bytes.length, 4).concat([7]);
  const head = [].concat(s1, s3, s4, s5, s6, s7), total = 16 + head.length + bytes.length + 4;
  const o = new Uint8Array(total); o.set([0x47, 0x52, 0x49, 0x42, 0, 0, 0, 2].concat(be(total, 8)), 0); o.set(head, 16); o.set(bytes, 16 + head.length); o.set([0x37, 0x37, 0x37, 0x37], total - 4);
  return o;
}

// cut a decoded field (grib.js: rows north to south, lon from lonW) to the box
function cut(field) {
  const g = field.grid, [S, W, N, E] = BOX, lonW = ((g.lonW + 540) % 360) - 180;
  const i0 = Math.max(0, Math.ceil((W - lonW) / g.di - 1e-6)), i1 = Math.min(g.ni - 1, Math.floor((E - lonW) / g.di + 1e-6));
  const j0 = Math.max(0, Math.ceil((g.latN - N) / g.dj - 1e-6)), j1 = Math.min(g.nj - 1, Math.floor((g.latN - S) / g.dj + 1e-6));
  if (i1 < i0 || j1 < j0) throw new Error("the box is outside the model grid");
  const ni = i1 - i0 + 1, nj = j1 - j0 + 1, v = new Float32Array(ni * nj);
  for (let j = 0; j < nj; j++) for (let i = 0; i < ni; i++) v[j * ni + i] = field.values[(j0 + j) * g.ni + i0 + i];
  return { ni, nj, la1: g.latN - j0 * g.dj, lo1: lonW + i0 * g.di, di: g.di, dj: g.dj, values: v };
}

async function exists(url) { try { const r = await fetch(url, { method: "HEAD", headers: UA }); return r.ok; } catch (e) { return false; } }
const iso = (t) => new Date(t).toISOString().replace(".000Z", "Z");
const ymd = (t) => new Date(t).toISOString().slice(0, 10).replace(/-/g, "");
const hh = (t) => String(new Date(t).getUTCHours()).padStart(2, "0");
function cycles(everyH, n) { const now = Date.now(), p = everyH * 3600000, out = []; for (let k = 0; k < n; k++) out.push(Math.floor(now / p) * p - k * p); return out; }

// Each model: latest() -> {run, steps: [{h, msgs: () => Promise<Uint8Array[]> (the 10 m U and V messages)}]}
const MODELS_DEF = {
  // Meteo-France AROME 0.01: every 3 h, published hour by hour: the newest run with at least 40 h, else the longest
  arome: {
    source: "Meteo-France AROME 0.01 (data.gouv.fr), Licence Ouverte 2.0",
    async latest() {
      const S3 = "https://meteofrance-pnt.s3.rbx.io.cloud.ovh.net/pnt/";
      const url = (run, h) => S3 + run + "/arome/001/SP1/arome__001__SP1__" + String(h).padStart(2, "0") + "H__" + run + ".grib2";
      let best = null;
      for (const t of cycles(3, 9)) {
        const run = iso(t); let n = 0; while (n < 60 && (await exists(url(run, n)))) n++;
        if (n && (!best || n > best.n)) best = { run, n };
        if (n >= 40) break;
      }
      if (!best) throw new Error("no AROME 0.01 run found on the Meteo-France open data server");
      const steps = []; for (let h = 0; h < best.n; h++) { const u = url(best.run, h); steps.push({ h, msgs: () => windMessages(u) }); }
      return { run: best.run, steps };
    },
  },
  // ECMWF IFS 0.25 open data: 00/12 UTC to 144 h (3-hourly), 06/18 UTC ("scda") to 90 h; byte ranges from the .index files
  ecmwf: {
    source: "ECMWF IFS 0.25 open data, CC BY 4.0",
    async latest() {
      const base = (t) => "https://data.ecmwf.int/forecasts/" + ymd(t) + "/" + hh(t) + "z/ifs/0p25/" + (hh(t) === "06" || hh(t) === "18" ? "scda" : "oper") + "/" + ymd(t) + hh(t) + "0000-";
      const tail = (t) => "-" + (hh(t) === "06" || hh(t) === "18" ? "scda" : "oper") + "-fc";
      for (const t of cycles(6, 6)) {
        const last = hh(t) === "06" || hh(t) === "18" ? 90 : 144;
        if (!(await exists(base(t) + last + "h" + tail(t) + ".index"))) continue;
        const steps = [];
        for (let h = 0; h <= last; h += 3) {
          const f = base(t) + h + "h" + tail(t);
          steps.push({ h, msgs: async () => {
            const idx = new TextDecoder().decode((await get(f + ".index")).buf).trim().split("\n").map((l) => JSON.parse(l));
            const want = idx.filter((x) => x.param === "10u" || x.param === "10v");
            if (want.length !== 2) throw new Error("no 10 m wind in " + f);
            return Promise.all(want.map(async (x) => (await get(f + ".grib2", [x._offset, x._offset + x._length - 1])).buf));
          } });
        }
        return { run: iso(t), steps };
      }
      throw new Error("no complete ECMWF open data run found");
    },
  },
  // NOAA GFS 0.25 (AWS open data bucket): every 6 h, hourly to 48 h then 3-hourly to 120 h; byte ranges from the .idx files
  gfs: {
    source: "NOAA GFS 0.25 (NOAA Open Data on AWS), public domain",
    async latest() {
      const B = "https://noaa-gfs-bdp-pds.s3.amazonaws.com";
      const file = (t, h) => B + "/gfs." + ymd(t) + "/" + hh(t) + "/atmos/gfs.t" + hh(t) + "z.pgrb2.0p25.f" + String(h).padStart(3, "0");
      const hours = []; for (let h = 0; h <= 48; h++) hours.push(h); for (let h = 51; h <= 120; h += 3) hours.push(h);
      for (const t of cycles(6, 6)) {
        if (!(await exists(file(t, 120) + ".idx"))) continue;
        return { run: iso(t), steps: hours.map((h) => ({ h, msgs: async () => {
          const f = file(t, h), idx = new TextDecoder().decode((await get(f + ".idx")).buf).trim().split("\n"), out = [];
          for (const v of ["UGRD", "VGRD"]) {
            const k = idx.findIndex((l) => l.indexOf(":" + v + ":10 m above ground:") > 0); if (k < 0) throw new Error("no " + v + " 10 m in " + f);
            const a = +idx[k].split(":")[1], b = k + 1 < idx.length ? +idx[k + 1].split(":")[1] - 1 : a + 4000000;
            out.push((await get(f, [a, b])).buf);
          }
          return out;
        } })) };
      }
      throw new Error("no complete GFS run found");
    },
  },
};

async function doModel(model) {
  const def = MODELS_DEF[model]; if (!def) throw new Error("model not supported: " + model);
  const meta = path.join(OUT, "wind-" + model + ".json"), { run, steps } = await def.latest();
  if (!FORCE && fs.existsSync(meta) && JSON.parse(fs.readFileSync(meta, "utf8")).run === run) { console.log(model, "run", run, "already written"); return false; }
  console.log(model, "run", run, steps.length, "steps");
  const parts = new Array(steps.length); let i = 0, bytesIn = 0;
  async function worker() {
    while (i < steps.length) {
      const k = i++, st = steps[k], msgs = await st.msgs();
      msgs.forEach((m) => (bytesIn += m.length));
      const parsed = G.parse(new Uint8Array(Buffer.concat(msgs.map((m) => Buffer.from(m)))));
      if (parsed.skipped.length || parsed.fields.length !== 2) throw new Error(st.h + " h: " + JSON.stringify(parsed.skipped) + " " + parsed.fields.length + " fields");
      parts[k] = parsed.fields.map((fl) => { const c = cut(fl); return grib2(Object.assign(c, { ref: fl.ref, fh: Math.round(fl.fcstH), param: fl.param })); });
      process.stdout.write(".");
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  const all = Buffer.concat(parts.flat().map((b) => Buffer.from(b)));
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, "wind-" + model + ".grb2"), all);
  fs.writeFileSync(meta, JSON.stringify({ model, run, made: new Date().toISOString(), steps: steps.length, hours: steps[steps.length - 1].h, box: BOX, bytes: all.length, source: def.source }, null, 1));
  console.log("\n" + model, "written:", (all.length / 1e6).toFixed(1), "MB from", (bytesIn / 1e6).toFixed(1), "MB of messages");
  return true;
}

(async () => {
  let failed = 0;
  for (const m of MODELS) { try { await doModel(m); } catch (e) { failed++; console.error(m + ": " + e.message); } }
  process.exit(failed ? 1 : 0);
})();
