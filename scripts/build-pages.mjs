import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pages = join(root, 'docs')
const read = file => readFile(join(root, file), 'utf8')
const write = (file, text) => writeFile(join(pages, file), text)
function replace(source, old, updated) {
  if (!source.includes(old)) throw new Error('Public build no longer matches source: ' + old.slice(0, 100))
  return source.replace(old, updated)
}
await mkdir(join(pages, 'demo'), { recursive: true })
const assets = ['style.css', 'documents.js', 'icons.js', 'osk-logo.svg']
for (const name of assets) await cp(join(root, 'public', name), join(pages, name))
await mkdir(join(pages, 'vendor/pdfjs'), { recursive: true })
// Public Pages includes only PDF.js modules needed by the synthetic Latin documents.
for (const name of ['LICENSE', 'pdf.min.mjs', 'pdf.worker.min.mjs']) {
  await cp(join(root, 'public/vendor/pdfjs', name), join(pages, 'vendor/pdfjs', name))
}
for (const [source, target] of [['output/pdf/invoice.pdf', 'invoice.pdf'], ['public/demo/delivery.png', 'delivery.png'], ['output/pdf/incomplete.pdf','incomplete.pdf']]) {
  await cp(join(root, source), join(pages, 'demo', target))
}
const fixtures = JSON.parse(await read('test/fixtures.json'))
await write('demo-data.js', '// Synthetic reference data; no AI request in the public build.\nexport const prepared = ' + JSON.stringify(Object.fromEntries(fixtures.map(x => [x.name, x.expected])), null, 2) + '\n')
await write('.nojekyll', '')
let html = await read('public/index.html')
html = replace(html, '<meta name="theme-color" content="#111111">', `<meta name="theme-color" content="#111111">\n  <meta http-equiv="Content-Security-Policy" content="default-src 'self'; connect-src 'self'; img-src 'self' blob: data:; worker-src 'self' blob:; script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'none'; form-action 'none'">`)
html = replace(html, 'href="/osk-logo.svg"', 'href="./osk-logo.svg"')
html = replace(html, 'href="/style.css"', 'href="./style.css"')
html = replace(html, 'src="/app.js"', 'src="./app.js"')
html = replace(html, 'class="brand" href="/"', 'class="brand" href="./"')
html = replace(html, 'src="/osk-logo.svg"', 'src="./osk-logo.svg"')
html = replace(html, 'Настройки AI</button>', 'О сценарии</button>')
html = replace(html, 'Загрузка настроек OpenRouter…', 'Локальный сценарий · AI не подключён')
html = replace(html, '<button id="upload" class="upload-area"><span class="upload-icon" data-icon="upload"></span><strong>Загрузить файлы</strong><small>или перетащите сюда</small><span class="file-limits">PDF, PNG, JPEG, WEBP · до 10 МБ</span></button>', '<button id="upload" class="upload-area" disabled><span class="upload-icon" data-icon="files"></span><strong>Учебные оригиналы</strong><small>Выберите готовый документ ниже</small><span class="file-limits">Загрузка своих файлов — в локальной версии</span></button>')
html = replace(html, 'multiple hidden>', 'multiple hidden disabled>')
html = replace(html, 'Загрузите файл или откройте демодокумент. Здесь появятся оригинал и поля для сверки.', 'Откройте один из трёх синтетических документов. Сверьте подготовленные поля с оригиналом и подтвердите результат.')
html = replace(html, '<span>Распознать</span>', '<span>Подставить демоданные</span>')
html = replace(html, 'Исходники и черновики сохраняются в этом браузере. Отправка в OpenRouter требует подтверждения.', 'Учебные оригиналы, правки и CSV остаются в этом браузере. Здесь нет AI-запросов. Для живого распознавания нужен локальный backend.')
html = replace(html, '<h2>Настройки AI</h2>', '<h2>Локальный сценарий</h2>')
html = replace(html, 'API-ключ хранится на сервере в переменной <code>OPENROUTER_API_KEY</code>. После изменения ключа перезапустите сервер.', 'Эта публичная версия показывает реальную локальную сверку, исправление и экспорт CSV на синтетических примерах. Подготовленные значения не получены живым AI. Для распознавания своих PDF и фото <a href="https://github.com/DaniilBezhenar/osk-ai-documents">запустите локальный backend из репозитория</a>.')
html = replace(html, '<label class="field"><span>Бесплатная модель OpenRouter</span><select id="models"></select></label>', '<label class="field" hidden><span>Модель</span><select id="models" disabled></select></label>')
html = replace(html, 'id="check-connection">Проверить подключение', 'id="check-connection" hidden disabled>Проверить подключение')
html = replace(html, 'Отправить файл в OpenRouter?', 'Подставить подготовленные данные?')
html = replace(html, 'OpenRouter и его провайдеры бесплатных моделей получат содержимое файла. Если прямое распознавание изображения не сработает, macOS может прочитать текст локально и отправить полученный текст в OpenRouter. Отправляйте только документы, которые вам разрешено передавать.', 'Будут использованы заранее подготовленные учебные значения. Это не результат живого распознавания. Никакие данные не отправляются на сервер.')
html = replace(html, 'Если распознавание пройдёт успешно, оно заменит текущие поля этого черновика.', 'Подготовленные значения заменят текущие поля этого черновика.')
html = replace(html, 'id="send-document">Отправить', 'id="send-document">Подставить')
await write('index.html', html)

let app = await read('public/app.js')
app = replace(app, "import { icon } from './icons.js'", "import { icon } from './icons.js'\nimport { prepared } from './demo-data.js'")
app = replace(app, "$('recognize').disabled = !state.configured || currentStatus === 'running' || Boolean(record.confirmedAt) || record.saving", "$('recognize').disabled = !Object.hasOwn(prepared, record.demoKey) || Boolean(record.confirmedAt) || record.saving")
app = replace(app, "$('recognize').title = state.configured ? '' : 'Настройте OPENROUTER_API_KEY на сервере'", "$('recognize').title = 'Подготовленные учебные значения, не результат AI'")
app = replace(app, "$('recognize').lastElementChild.textContent = currentStatus === 'running' ? 'Распознаётся…' : 'Распознать'", "$('recognize').lastElementChild.textContent = 'Подставить демоданные'")
app = replace(app, "const message = currentStatus === 'running' ? 'OpenRouter обрабатывает документ…'\n    : record.error || (record.sourceModel ? (record.sourceMethod === 'local-ocr-openrouter' ? 'Локальный OCR → OpenRouter · ' : 'Извлечено моделью ') + record.sourceModel : '')", "const message = record.sourceMethod === 'prepared-demo' ? 'Подготовленные учебные значения · не живой AI' : ''")
app = replace(app, 'async function acceptFiles(files) {\n  if (!state.booted) return', 'async function acceptFiles(files, demoKey) {\n  if (!state.booted || !Object.hasOwn(prepared, demoKey)) return')
app = replace(app, 'status: \'queued\', data: draft(),', 'status: \'queued\', data: draft(), demoKey,')
app = replace(app, "fetch('/demo/' + path)", "fetch('./demo/' + path)")
app = replace(app, 'await acceptFiles([new File([await response.blob()], name, { type: mime })])', 'await acceptFiles([new File([await response.blob()], name, { type: mime })], key)')
const start = app.indexOf('async function api(path, body) {')
const end = app.indexOf('function updateField(event)', start)
if (start < 0 || end < 0) throw new Error('Extraction section mismatch')
app = app.slice(0, start) + `function recognize(record) {
  if (!record || record.confirmedAt || !Object.hasOwn(prepared, record.demoKey)) return
  record.data = structuredClone(prepared[record.demoKey])
  record.sourceMethod = 'prepared-demo'
  record.sourceModel = null
  record.error = ''
  record.status = 'review'
  record.reviewed = true
  record.acknowledged = false
  writeDraft(record)
  render()
}

` + app.slice(end)
// No handlers or API code for loading user originals or connecting OpenRouter in a static build.
const uploadStart = app.indexOf("  $('upload').addEventListener('click'")
const uploadEnd = app.indexOf("  for (const button of document.querySelectorAll('[data-sample]'))", uploadStart)
if (uploadStart < 0 || uploadEnd < 0) throw new Error('Upload section mismatch')
app = app.slice(0, uploadStart) + `  $('drop-zone').addEventListener('dragover', event => event.preventDefault())
  $('drop-zone').addEventListener('drop', event => event.preventDefault())
` + app.slice(uploadEnd)
const settingsStart = app.indexOf("  $('models').addEventListener('change'")
const settingsEnd = app.indexOf("  $('recognize').addEventListener('click'", settingsStart)
if (settingsStart < 0 || settingsEnd < 0) throw new Error('Settings section mismatch')
app = app.slice(0, settingsStart) + app.slice(settingsEnd)
app = replace(app, "$('consent-file').textContent = record.name + ' · ' + state.model", "$('consent-file').textContent = record.name + ' · синтетический пример'")
app = replace(app, 'if (active() && state.model) recognize(active(), state.model)', 'if (active()) recognize(active())')
app = replace(app, "link.download = 'osk-documents.csv'", "link.download = 'osk-documents-demo.csv'")
app = replace(app, 'state.records = (await listRecords()).sort((a, b) => b.createdAt - a.createdAt)', 'state.records = (await listRecords()).filter(record => Object.hasOwn(prepared, record.demoKey)).sort((a, b) => b.createdAt - a.createdAt)')
const configStart = app.lastIndexOf("try {\n  const response = await fetch('/api/config')")
if (configStart < 0) throw new Error('Config section mismatch')
app = app.slice(0, configStart) + "$('connection-state').textContent = 'Локальный сценарий · AI не подключён'\n"
await write('app.js', app)
let storage = await read('public/storage.js')
storage = replace(storage, "indexedDB.open('osk-documents', 1)", "indexedDB.open('osk-ai-documents-public-demo-v1', 1)")
await write('storage.js', storage)
let preview = await read('public/pdf-preview.js')
preview = replace(preview, "from '/vendor/pdfjs/pdf.min.mjs'", "from './vendor/pdfjs/pdf.min.mjs'")
preview = replace(preview, "const assetRoot = '/vendor/pdfjs/'", "const assetRoot = new URL('./vendor/pdfjs/', import.meta.url).href")
await write('pdf-preview.js', preview)
console.log('Public GitHub Pages built in docs/; no backend, user upload, or live AI.')
