import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const helper = fileURLToPath(new URL('../scripts/ocr-image.swift', import.meta.url))

// A platform-specific fallback. No shell, API key, original filename, temporary
// document file, or third-party dependency is needed. Failure is non-fatal.
export function recognizeLocally(bytes) {
  if (process.platform !== 'darwin') return Promise.resolve(null)
  return new Promise(resolve => {
    let child
    try {
      child = spawn('/usr/bin/swift', [helper], {
        stdio: ['pipe', 'pipe', 'ignore'],
        env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: process.env.HOME ?? '/tmp',
          TMPDIR: process.env.TMPDIR ?? '/tmp', LANG: 'en_US.UTF-8' },
      })
    } catch { resolve(null); return }
    let size = 0
    const chunks = []
    let done = false
    const finish = value => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(value)
    }
    const timer = setTimeout(() => { child.kill('SIGKILL'); finish(null) }, 45_000)
    child.on('error', () => finish(null))
    child.stdin.on('error', () => {})
    child.stdout.on('data', chunk => {
      size += chunk.length
      if (size > 128_000) { child.kill('SIGKILL'); finish(null) }
      else chunks.push(chunk)
    })
    child.on('close', code => {
      const text = code === 0 ? Buffer.concat(chunks).toString('utf8').trim() : ''
      finish(text.length && text.length <= 32_000 ? text : null)
    })
    child.stdin.end(bytes)
  })
}
