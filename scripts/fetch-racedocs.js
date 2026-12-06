#!/usr/bin/env node
// MaxRace race documents: reads the official notice board of each event we race (racingrulesofsailing.org) and keeps a copy
// of every event document (notice of race, sailing instructions, notices to competitors, results) with a list the apps read.
//
//   node scripts/fetch-racedocs.js [--out=docs]
//
// Events are listed in scripts/racedocs-events.json: {id, name, albo (the notice board URL), until (last day to check)}.
// Output: <out>/<event id>/index.json {id, name, albo, checked, docs: [{id, title, date, file, bytes, first}]} and the PDFs.
// Documents already kept are not downloaded again; a document the board no longer lists stays, marked removed.
"use strict";
const fs = require("fs");
const path = require("path");

const arg = (k, d) => { const a = process.argv.find((x) => x.startsWith("--" + k + "=")); return a ? a.split("=")[1] : d; };
const OUT = path.resolve(arg("out", "docs"));
const EVENTS = JSON.parse(fs.readFileSync(path.join(__dirname, "racedocs-events.json"), "utf8"));
const UA = { "User-Agent": "MaxRace-docs/1.0 (sailing race tool)" };

const decode = (s) => s.replace(/&amp;/g, "&").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();

// the "Event" section of the board: rows with a link to /documents/<id> and a date
function parseBoard(html) {
  const ev = html.indexOf(">Event<"), gen = html.indexOf(">General<", ev + 1);
  const part = html.slice(ev >= 0 ? ev : 0, gen > ev ? gen : html.length), out = [];
  const re = /<tr id="document-row-(\d+)">[\s\S]*?<a[^>]*href="\/documents\/\1"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<td class="nowrap">\s*(\d{4}-\d{2}-\d{2})/g;
  let m; while ((m = re.exec(part))) out.push({ id: m[1], title: decode(m[2].replace(/<[^>]+>/g, "")), date: m[3] });
  return out;
}

async function doEvent(e) {
  const today = new Date().toISOString().slice(0, 10);
  if (e.until && e.until < today) { console.log(e.id, "finished on", e.until, "- not checked"); return; }
  const dir = path.join(OUT, e.id), idxPath = path.join(dir, "index.json");
  const idx = fs.existsSync(idxPath) ? JSON.parse(fs.readFileSync(idxPath, "utf8")) : { id: e.id, name: e.name, albo: e.albo, docs: [] };
  const r = await fetch(e.albo, { headers: UA }); if (!r.ok) throw new Error("notice board: HTTP " + r.status);
  const board = parseBoard(await r.text()); if (!board.length) throw new Error("no documents found on the notice board (page changed?)");
  fs.mkdirSync(dir, { recursive: true });
  let added = 0;
  for (const d of board) {
    let k = idx.docs.find((x) => x.id === d.id);
    if (k) { k.title = d.title; k.date = d.date; delete k.removed; if (fs.existsSync(path.join(dir, k.file))) continue; }
    const res = await fetch("https://www.racingrulesofsailing.org/documents/" + d.id, { headers: UA });
    if (!res.ok) { console.error(e.id, d.id, "HTTP " + res.status); continue; }
    const buf = Buffer.from(await res.arrayBuffer()), pdf = buf.slice(0, 4).toString() === "%PDF";
    const file = d.id + (pdf ? ".pdf" : ".bin");
    fs.writeFileSync(path.join(dir, file), buf);
    if (!k) { k = { id: d.id, title: d.title, date: d.date, first: new Date().toISOString() }; idx.docs.push(k); added++; }
    k.file = file; k.bytes = buf.length;
  }
  idx.docs.forEach((x) => { if (!board.some((d) => d.id === x.id)) x.removed = true; });
  idx.docs.sort((a, b) => (a.date + a.id).localeCompare(b.date + b.id));
  idx.name = e.name; idx.albo = e.albo; idx.checked = new Date().toISOString();
  fs.writeFileSync(idxPath, JSON.stringify(idx, null, 1));
  console.log(e.id, board.length, "documents on the board,", added, "new");
}

(async () => {
  let failed = 0;
  for (const e of EVENTS) { try { await doEvent(e); } catch (x) { failed++; console.error(e.id + ": " + x.message); } }
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, "events.json"), JSON.stringify(EVENTS.map((e) => ({ id: e.id, name: e.name, until: e.until })), null, 1));
  process.exit(failed ? 1 : 0);
})();
