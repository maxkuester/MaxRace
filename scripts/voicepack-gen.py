# MaxRace voice pack: every piece MaxRace says (voicepack.js), spoken by a natural voice made on this Mac with
# Chatterbox Multilingual (Resemble AI, MIT licence). Nothing leaves the Mac.
#
#   ~/Documents/MaxRace/voce-clone/.venv/bin/python scripts/voicepack-gen.py  [voice.m4a] [--ex=0.5] [--only=key1,key2] [--force]
#
# voice.m4a: optional, 10 s to 1 min of someone talking (who agreed to it) to clone that voice; without it the model's
# own voice is used. --ex: how lively (0.3 calm .. 0.8 sharp). The clips go to voicepack/ (one .m4a each, plus
# index.json); pieces already made are kept unless --force. voicepack/ is not committed (a voice is personal and the
# repository is public); scripts/build-native-web.js copies it into the app when it is there.
import json, os, subprocess, sys, time, tempfile
import numpy as np, soundfile as sf, librosa, torch

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "voicepack")
args = [a for a in sys.argv[1:] if not a.startswith("--")]
only = next((a.split("=", 1)[1] for a in sys.argv if a.startswith("--only=")), None)
force = "--force" in sys.argv
ex = float(next((a.split("=", 1)[1] for a in sys.argv if a.startswith("--ex=")), 0.5))
tmp = tempfile.mkdtemp()
ref = None
if args:   # the reference: to 24 kHz mono wav (macOS afconvert reads m4a, mp3, wav, caf)
    ref = os.path.join(tmp, "ref.wav")
    subprocess.run(["afconvert", "-f", "WAVE", "-d", "LEI16@24000", "-c", "1", os.path.abspath(args[0]), ref], check=True)

units = json.loads(subprocess.run(["node", "-e", "process.stdout.write(JSON.stringify(require(%r).units().map(u=>Object.assign(u,{f:require(%r).file(u.k)}))))"
                                   % (os.path.join(ROOT, "voicepack.js"), os.path.join(ROOT, "voicepack.js"))],
                                  capture_output=True, text=True, check=True).stdout)
if only:
    keep = set(only.split(","))
    units = [u for u in units if u["k"] in keep]
os.makedirs(OUT, exist_ok=True)
idx_path = os.path.join(OUT, "index.json")
idx = json.load(open(idx_path)) if os.path.exists(idx_path) else {"files": {}}

from chatterbox.mtl_tts import ChatterboxMultilingualTTS
dev = "mps" if torch.backends.mps.is_available() else "cpu"
m = ChatterboxMultilingualTTS.from_pretrained(device=dev)
if ref:
    m.prepare_conditionals(ref, exaggeration=ex)
print("model ready on", dev, "-", len(units), "pieces", flush=True)

def gen(text, temp=0.7):
    wav = m.generate(text, language_id="it", exaggeration=ex, cfg_weight=0.5, temperature=temp).squeeze(0).cpu().numpy()
    return wav

def pieces_of(wav, n):
    """split a batch read aloud ("Uno. Due. Tre.") at its pauses; None if it does not give n pieces"""
    iv = librosa.effects.split(wav, top_db=32, frame_length=1024, hop_length=256)
    segs = []
    for a, b in iv:                                   # pauses under 0.16 s are inside a piece, not between two
        if segs and a - segs[-1][1] < 0.16 * m.sr:
            segs[-1][1] = b
        else:
            segs.append([a, b])
    segs = [s for s in segs if s[1] - s[0] > 0.08 * m.sr]
    if len(segs) != n:
        return None
    pad = int(0.02 * m.sr)
    return [wav[max(0, a - pad):b + pad] for a, b in segs]

def save(u, y):
    y = y / max(1e-6, np.max(np.abs(y))) * 0.89      # same loudness for every piece
    w = os.path.join(tmp, "c.wav")
    sf.write(w, y, m.sr)
    subprocess.run(["afconvert", "-f", "m4af", "-d", "aac", "-b", "64000", w, os.path.join(OUT, u["f"])], check=True)
    idx["files"][u["k"]] = u["f"]

def plausible(u, y):
    d = len(y) / m.sr
    return d < 0.35 + 0.11 * len(u["say"]) and d > 0.03 * len(u["say"])

todo = [u for u in units if force or u["k"] not in idx["files"] or not os.path.exists(os.path.join(OUT, u["f"]))]
# short pieces in batches of up to 8 read as one sentence; the long ones (with commas, or many words) alone
alone = [u for u in todo if "," in u["say"][:-1] or len(u["say"].split()) > 6]
short = [u for u in todo if u not in alone]
batches = [short[i:i + 8] for i in range(0, len(short), 8)] + [[u] for u in alone]
t0 = time.time()
done = 0
while batches:
    b = batches.pop(0)
    text = " ".join(u["say"] for u in b)
    got = None
    for temp in (0.7, 0.6, 0.8):
        wav = gen(text, temp)
        if len(b) == 1:
            y, _ = librosa.effects.trim(wav, top_db=32)
            got = [y] if plausible(b[0], y) else None
        else:
            got = pieces_of(wav, len(b))
            if got and not all(plausible(u, y) for u, y in zip(b, got)):
                got = None
        if got:
            break
    if not got:
        if len(b) > 1:                                # split the batch and try the halves
            h = len(b) // 2
            batches[0:0] = [b[:h], b[h:]]
            print("   split", [u["k"] for u in b], flush=True)
            continue
        y, _ = librosa.effects.trim(wav, top_db=32)    # alone and still odd: keep the last take
        got = [y]
        print("   check by ear:", b[0]["k"], flush=True)
    for u, y in zip(b, got):
        save(u, y)
        done += 1
    json.dump(idx, open(idx_path, "w"), ensure_ascii=False, indent=0)
    print("%3d/%d %6.0fs  %s" % (done, len(todo), time.time() - t0, " | ".join("%s %.2fs" % (u["k"], len(y) / m.sr) for u, y in zip(b, got))), flush=True)
idx["sr"] = m.sr
idx["made"] = time.strftime("%Y-%m-%d %H:%M")
json.dump(idx, open(idx_path, "w"), ensure_ascii=False, indent=0)
print("done:", len(idx["files"]), "pieces in", OUT)
