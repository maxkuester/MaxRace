#!/bin/sh
# Builds the Mac helpers: listening (native/mac/listen.swift) and the PDF reader (native/mac/pdftext.swift);
# the listening helper as a universal binary in build/mac/mr-listen.
# The Info.plist with the microphone and speech recognition reasons is embedded in the binary (macOS asks for both).
set -e
cd "$(dirname "$0")/.."
mkdir -p build/mac
cat > build/mac/listen-Info.plist <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.maxrace.dash.listen</string>
<key>CFBundleName</key><string>MaxRace</string>
<key>NSMicrophoneUsageDescription</key><string>MaxRace ascolta quello che dici a NavigatorAI.</string>
<key>NSSpeechRecognitionUsageDescription</key><string>MaxRace trasforma in testo quello che dici a NavigatorAI.</string>
</dict></plist>
EOF
for a in arm64 x86_64; do
  swiftc -O -target $a-apple-macos12 native/mac/listen.swift -o build/mac/mr-listen-$a \
    -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker build/mac/listen-Info.plist
done
lipo -create build/mac/mr-listen-arm64 build/mac/mr-listen-x86_64 -output build/mac/mr-listen
rm build/mac/mr-listen-arm64 build/mac/mr-listen-x86_64
codesign -s - -f -i com.maxrace.dash.listen build/mac/mr-listen
# the PDF reader for race documents (PDFKit text, Vision OCR for scans)
for a in arm64 x86_64; do swiftc -O -target $a-apple-macos12 native/mac/pdftext.swift -o build/mac/mr-pdftext-$a; done
lipo -create build/mac/mr-pdftext-arm64 build/mac/mr-pdftext-x86_64 -output build/mac/mr-pdftext
rm build/mac/mr-pdftext-arm64 build/mac/mr-pdftext-x86_64
codesign -s - -f -i com.maxrace.dash.pdftext build/mac/mr-pdftext
echo "build/mac/mr-listen build/mac/mr-pdftext"
