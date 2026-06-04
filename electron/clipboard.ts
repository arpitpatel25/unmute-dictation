import { clipboard, app } from 'electron'
import { execFile } from 'child_process'
import { existsSync } from 'fs'
import path from 'path'
import { keyListener } from './keyListener'

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Get the path to the key-poster binary.
 * In packaged app: Contents/Resources/bin/key-poster
 * In dev: resources/bin/key-poster
 */
function getKeyPosterPath(): string | null {
  const candidates = [
    path.join(process.resourcesPath || '', 'bin', 'key-poster'),
    path.join(app.getAppPath(), 'resources', 'bin', 'key-poster'),
    path.join(__dirname, '..', '..', 'resources', 'bin', 'key-poster'),
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

/**
 * Simulate a keyboard shortcut. Three strategies (in priority order):
 *
 * 1. Globe-listener stdin (fastest ~5ms, sends CGEvent from globe-listener process)
 * 2. key-poster binary (fast ~15ms, spawns separate process with CGEvent)
 * 3. osascript fallback (slow ~180ms, spawns AppleScript process)
 *
 * In packaged apps, globe-listener's CGEvent may not have Accessibility permission
 * since it runs as a helper binary. key-poster and osascript spawn as child processes
 * of the main app and inherit its Accessibility grant.
 */
async function simulateKeyCombo(key: string, modifier: string): Promise<void> {
  if (process.platform !== 'darwin') {
    throw new Error('Key simulation not implemented for this platform')
  }

  // For paste: try key-poster (CGEvent, ~15ms) first, fall back to osascript (~180ms)
  // on non-zero exit. key-poster runs as a child of the main app and inherits its
  // Accessibility grant, unlike globe-listener which has its own (often missing) grant.
  // Copy still goes through osascript — it has its own clipboard-read verify upstream,
  // and CGEvent-based copy historically dropped (clipboard empty despite success).
  if (key === 'v' && modifier === 'command') {
    const t0 = Date.now()
    try {
      await simulateViaKeyPoster('paste')
      console.log(`[clipboard] paste via key-poster ok in ${Date.now() - t0}ms`)
      return
    } catch (err) {
      const dt = Date.now() - t0
      console.warn(`[clipboard] key-poster paste failed in ${dt}ms, falling back to osascript:`, err instanceof Error ? err.message : err)
      const t1 = Date.now()
      await simulateViaOsascript(key, modifier)
      console.log(`[clipboard] paste via osascript (fallback) ok in ${Date.now() - t1}ms`)
      return
    }
  }

  const t0 = Date.now()
  await simulateViaOsascript(key, modifier)
  console.log(`[clipboard] ${key} via osascript ok in ${Date.now() - t0}ms`)
}

function simulateViaKeyPoster(command: string | null): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!command) {
      reject(new Error('No key-poster command'))
      return
    }
    const binaryPath = getKeyPosterPath()
    if (!binaryPath) {
      reject(new Error('key-poster binary not found'))
      return
    }
    execFile(binaryPath, [command], (err, _stdout, stderr) => {
      if (err) {
        reject(new Error(`key-poster exit ${err.code ?? 'err'}${stderr ? `: ${stderr.trim()}` : ''}`))
      } else {
        resolve()
      }
    })
  })
}

function simulateViaOsascript(key: string, modifier: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const script = `tell application "System Events" to keystroke "${key}" using ${modifier} down`
    // Use execFile to skip shell overhead (~10-20ms faster than exec)
    execFile('/usr/bin/osascript', ['-e', script], (err, _stdout, stderr) => {
      if (err) {
        console.error(`[clipboard] osascript error:`, err.message, stderr ? `stderr: ${stderr}` : '')
        reject(err)
      } else {
        resolve()
      }
    })
  })
}

/**
 * Try to capture selected text from the active application.
 *
 * Strategy:
 * 1. First, try simulating Cmd+C via globe-listener/osascript (requires Accessibility permission)
 * 2. If that fails, fall back to reading the current clipboard contents
 *    (user must have manually copied text with Cmd+C before triggering)
 *
 * @param useClipboardFallback If true, reads clipboard as fallback when osascript fails
 */
export async function captureSelectedText(useClipboardFallback: boolean = false): Promise<string | null> {
  try {
    // Save current clipboard content
    const savedClipboard = clipboard.readText()
    console.log('[clipboard] Current clipboard length:', savedClipboard.length)

    // Clear clipboard to detect if Cmd+C actually copies something new
    clipboard.writeText('')

    // Try to simulate Cmd+C
    try {
      await simulateKeyCombo('c', 'command')
      // Wait for clipboard to update
      await sleep(150)

      // Read the new clipboard content
      const selectedText = clipboard.readText()
      console.log('[clipboard] After Cmd+C, clipboard length:', selectedText.length, 'text:', selectedText ? JSON.stringify(selectedText.substring(0, 80)) : 'empty')

      // Restore original clipboard
      clipboard.writeText(savedClipboard)

      // If clipboard is still empty, nothing was selected
      if (!selectedText || selectedText.trim() === '') {
        console.log('[clipboard] No text was selected via Cmd+C')
        return null
      }

      return selectedText
    } catch {
      // Simulation failed — Accessibility not granted
      console.log('[clipboard] Cmd+C simulation failed (Accessibility permission needed)')

      // Restore clipboard (we cleared it above)
      clipboard.writeText(savedClipboard)

      // Fallback: use clipboard contents as context if requested
      if (useClipboardFallback && savedClipboard && savedClipboard.trim() !== '') {
        console.log('[clipboard] Using clipboard contents as context (fallback), length:', savedClipboard.length)
        console.log('[clipboard] Clipboard preview:', JSON.stringify(savedClipboard.substring(0, 100)))
        return savedClipboard
      }

      return null
    }
  } catch (err) {
    console.error('[clipboard] Failed to capture selected text:', err)
    return null
  }
}

export async function injectOutput(text: string): Promise<void> {
  const tStart = Date.now()
  clipboard.writeText(text)
  console.log(`[clipboard] writeText (${text.length} chars) in ${Date.now() - tStart}ms`)

  // Brief wait so the pasteboard write is observable to the target app before
  // we post Cmd+V — defeats a cross-process pasteboard-sync race that can
  // otherwise cause the paste to pick up stale clipboard content.
  await sleep(8)

  try {
    await simulateKeyCombo('v', 'command')
    console.log(`[clipboard] injectOutput total: ${Date.now() - tStart}ms`)
  } catch (err) {
    console.error(`[clipboard] Auto-paste FAILED after ${Date.now() - tStart}ms:`, err instanceof Error ? err.message : err)
    console.log('[clipboard] Text is in clipboard, user can Cmd+V manually')
  }
}

export function copyToClipboard(text: string): void {
  clipboard.writeText(text)
  console.log('[clipboard] Text copied to clipboard, length:', text.length)
}
