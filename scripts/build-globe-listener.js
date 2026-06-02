const { execSync } = require('child_process')
const path = require('path')
const fs = require('fs')

const SWIFT_SOURCE = path.resolve(__dirname, '../native/macos/globe-listener.swift')
const OUTPUT_DIR = path.resolve(__dirname, '../resources/bin')
const OUTPUT_BINARY = path.join(OUTPUT_DIR, 'globe-listener')

// Only compile on macOS
if (process.platform !== 'darwin') {
  console.log('[globe-listener] Skipping compilation (not macOS)')
  process.exit(0)
}

// Ensure output directory exists
if (!fs.existsSync(OUTPUT_DIR)) {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true })
}

// Skip if binary already exists and source hasn't changed
if (fs.existsSync(OUTPUT_BINARY)) {
  const srcStat = fs.statSync(SWIFT_SOURCE)
  const binStat = fs.statSync(OUTPUT_BINARY)
  if (binStat.mtime > srcStat.mtime) {
    console.log('[globe-listener] Binary is up to date, skipping compilation')
    process.exit(0)
  }
}

console.log('[globe-listener] Compiling Swift binary...')

// Pin the deployment target so the binary stays compatible with older macOS
// regardless of the build machine's OS. Without this, swiftc inherits the
// host's deployment target (e.g. macOS 26), and the binary then fails to load
// on older systems with: dyld: Library not loaded: libswift_DarwinFoundation2.dylib.
// Note: swiftc ignores MACOSX_DEPLOYMENT_TARGET, so the target triple must be explicit.
const MACOS_DEPLOYMENT_TARGET = '12.0'
const SWIFT_ARCH = process.arch === 'x64' ? 'x86_64' : process.arch // arm64 stays arm64
const SWIFT_TARGET = `${SWIFT_ARCH}-apple-macos${MACOS_DEPLOYMENT_TARGET}`

try {
  execSync(
    `swiftc -O -target ${SWIFT_TARGET} -o "${OUTPUT_BINARY}" "${SWIFT_SOURCE}" -framework AppKit -framework CoreGraphics -framework Foundation`,
    { stdio: 'inherit' }
  )
  // Make executable
  fs.chmodSync(OUTPUT_BINARY, 0o755)
  console.log('[globe-listener] Compilation successful:', OUTPUT_BINARY)
} catch (error) {
  console.error('[globe-listener] Compilation failed:', error.message)
  console.error('[globe-listener] Make sure Xcode Command Line Tools are installed: xcode-select --install')
  process.exit(1)
}
