import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { config, ApiError, checkConnection, extract } from './openrouter.js'
import { maxBytes } from '../public/documents.js'

const staticFiles = new Map([
  ['/', ['../public/index.html', 'text/html; charset=utf-8']],
  ['/style.css', ['../public/style.css', 'text/css; charset=utf-8']],
  ['/osk-logo.svg', ['../public/osk-logo.svg', 'image/svg+xml']],
  ...['app', 'documents', 'storage', 'icons', 'pdf-preview'].map(name =>
    [`/${name}.js`, [`../public/${name}.js`, 'text/javascript; charset=utf-8']]),
  ['/demo/invoice.pdf', ['../output/pdf/invoice.pdf', 'application/pdf']],
  ['/demo/delivery.png', ['../public/demo/delivery.png', 'image/png']],
  ['/demo/incomplete.pdf', ['../output/pdf/incomplete.pdf', 'application/pdf']],
])
const pdfAssets = new Map([
  ['mjs', 'text/javascript; charset=utf-8'], ['bcmap', 'application/octet-stream'],
  ['pfb', 'application/octet-stream'], ['ttf', 'font/ttf'], ['wasm', 'application/wasm'],
])
const pdfAssetPath = /^\/vendor\/pdfjs\/(?:(?:cmaps|standard_fonts|wasm)\/)?[a-zA-Z0-9._-]+\.(mjs|bcmap|pfb|ttf|wasm)$/

const jsonLimit = Math.ceil(maxBytes / 3) * 4 + 4096

function send(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(payload))
}

async function body(req) {
  if (Number(req.headers['content-length']) > jsonLimit) throw new ApiError(413, 'Максимальный размер файла — 10 МБ.')
  let size = 0
  const chunks = []
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > jsonLimit) throw new ApiError(413, 'Максимальный размер файла — 10 МБ.')
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new ApiError(400, 'Некорректный формат запроса.')
  }
}

export function appServer(settings = config(), fetcher = fetch) {
  let inFlight = 0
  return createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' blob: data:; worker-src 'self'; script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
    try {
      if (!/^(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/.test(req.headers.host ?? '')) {
        throw new ApiError(403, 'Откройте приложение через его локальный адрес.')
      }
      if (req.method === 'GET' && req.url === '/api/config') {
        return send(res, 200, { configured: Boolean(settings.key), models: settings.models })
      }
      if (req.method === 'POST' && ['/api/extract', '/api/connection'].includes(req.url)) {
        const origin = req.headers.origin
        if ((origin && origin !== `http://${req.headers.host}`) || req.headers['sec-fetch-site'] === 'cross-site') {
          throw new ApiError(403, 'Запрос должен исходить из приложения.')
        }
        if (req.url === '/api/connection') {
          return send(res, 200, await checkConnection(settings, fetcher))
        }
        if (req.headers['content-type']?.split(';')[0] !== 'application/json') {
          throw new ApiError(415, 'Ожидается запрос в формате JSON.')
        }
        if (inFlight >= 2) throw new ApiError(429, 'Идёт обработка других файлов. Повторите запрос чуть позже.')
        inFlight += 1
        try {
          return send(res, 200, await extract(await body(req), settings, fetcher))
        } finally {
          inFlight -= 1
        }
      }
      const asset = pdfAssetPath.exec(req.url)
      const file = staticFiles.get(req.url) ?? (asset ? ['../public' + req.url, pdfAssets.get(asset[1])] : null)
      if (req.method === 'GET' && file) {
        const data = await readFile(new URL(file[0], import.meta.url))
        res.writeHead(200, { 'Content-Type': file[1], 'Cache-Control': 'no-cache' })
        return res.end(data)
      }
      send(res, 404, { error: 'Страница не найдена.' })
    } catch (error) {
      if (error.status === 413) {
        res.setHeader('Connection', 'close')
        req.resume()
      }
      send(res, error.status ?? 500, { error: error.status ? error.message : 'Ошибка сервера.' })
    }
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 4173)
  appServer().listen(port, '127.0.0.1', () => console.log(`OSK Documents · http://127.0.0.1:${port}`))
}
