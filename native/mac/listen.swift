// MaxRace for Mac: listening. Electron has no speech recognition, so the desktop app runs this small helper for
// NavigatorAI's voice mode: it listens on the microphone with Apple's speech recognition (on the Mac when the language
// allows it) and prints one JSON line per update on stdout:
//   {"partial":"..."}   while you speak
//   {"final":"..."}     when you stop talking (about 1.2 s of silence), or "" if nothing was said within the timeout
//   {"error":"..."}     no permission, no microphone, no recogniser
// Usage: mr-listen [it-IT] [timeout seconds, default 8]. It exits after the final line.
// Built by scripts/build-mac-listen.sh into build/mac/mr-listen (universal), shipped in the app's resources.
import Foundation
import Speech
import AVFoundation

setvbuf(stdout, nil, _IOLBF, 0)
let args = CommandLine.arguments
let lang = args.count > 1 ? args[1] : "it-IT"
let timeout = args.count > 2 ? (Double(args[2]) ?? 8) : 8

func out(_ k: String, _ v: String) {
    let d = try! JSONSerialization.data(withJSONObject: [k: v])
    print(String(data: d, encoding: .utf8)!)
}
func fail(_ m: String) -> Never { out("error", m); exit(1) }

let engine = AVAudioEngine()
var request: SFSpeechAudioBufferRecognitionRequest?
var task: SFSpeechRecognitionTask?
var last = "", lastChange = Date(), started = Date(), finished = false

func finish(_ text: String) {
    if finished { return }
    finished = true
    engine.stop(); engine.inputNode.removeTap(onBus: 0)
    request?.endAudio(); task?.cancel()
    out("final", text)
    exit(0)
}

func start() {
    guard let rec = SFSpeechRecognizer(locale: Locale(identifier: lang)), rec.isAvailable else { fail("riconoscimento vocale non disponibile per " + lang) }
    let req = SFSpeechAudioBufferRecognitionRequest()
    req.shouldReportPartialResults = true
    if rec.supportsOnDeviceRecognition { req.requiresOnDeviceRecognition = true }
    req.taskHint = .dictation
    request = req
    let input = engine.inputNode
    let fmt = input.outputFormat(forBus: 0)
    if fmt.channelCount == 0 { fail("nessun microfono") }
    input.installTap(onBus: 0, bufferSize: 1024, format: fmt) { buf, _ in req.append(buf) }
    engine.prepare()
    do { try engine.start() } catch { fail("microfono: " + error.localizedDescription) }
    task = rec.recognitionTask(with: req) { res, err in
        if let r = res {
            let t = r.bestTranscription.formattedString
            if t != last { last = t; lastChange = Date(); out("partial", t) }
            if r.isFinal { DispatchQueue.main.async { finish(t) } }
        } else if err != nil {
            DispatchQueue.main.async { finish(last) }
        }
    }
    started = Date(); lastChange = Date()
    // end of turn: 1.2 s without new words after something was said; nothing at all for `timeout` seconds
    Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { _ in
        let now = Date()
        if !last.isEmpty && now.timeIntervalSince(lastChange) > 1.2 { finish(last) }
        else if last.isEmpty && now.timeIntervalSince(started) > timeout { finish("") }
        else if now.timeIntervalSince(started) > 60 { finish(last) }
    }
}

SFSpeechRecognizer.requestAuthorization { st in
    DispatchQueue.main.async {
        guard st == .authorized else { fail("permesso di riconoscimento vocale negato (Impostazioni di Sistema › Privacy › Riconoscimento vocale)") }
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized: start()
        case .notDetermined: AVCaptureDevice.requestAccess(for: .audio) { ok in DispatchQueue.main.async { if ok { start() } else { fail("permesso microfono negato") } } }
        default: fail("permesso microfono negato (Impostazioni di Sistema › Privacy › Microfono)")
        }
    }
}
RunLoop.main.run()
