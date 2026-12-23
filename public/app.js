import { blankItem, draft, exportCsv, fileSignatureMatches, fileTypes, formatMoney, maxBytes, types, validate } from './documents.js'
import { icon } from './icons.js'
import { deleteRecord, listRecords, putRecord } from './storage.js'

const $ = id => document.getElementById(id)
const html = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char])

const demo = {
  invoice: ['invoice.pdf', 'Демо-счёт OSK-1042.pdf', 'application/pdf'],
  delivery: ['delivery.png', 'Демо-накладная ND-0083.png', 'image/png'],
  incomplete: ['incomplete.pdf', 'Демо-счёт OSK-1043 без даты.pdf', 'application/pdf'],
}
const state = {
  records: [], activeId: null, previewId: null, previewUrl: '', stopPreview: null,
  configured: false, models: [], model: '', running: new Set(), busySamples: new Set(), booted: false,
}
const active = () => state.records.find(record => record.id === state.activeId)
const statuses = {
  queued: 'В очереди', running: 'Распознаётся', review: 'На проверке',
  confirmed: 'Подтверждён', error: 'Ошибка AI',
}
const status = record => state.running.has(record.id) ? 'running' : record.status

function note(id, text, tone = 'info') {
  const box = $(id)
  box.hidden = !text
  box.dataset.tone = tone
  box.textContent = text
}

function notify(text, tone) {
  note('notice', text, tone)
}

function writeDraft(record) {
  putRecord(record).catch(() => notify('Не удалось сохранить черновик в браузере. Проверьте свободное место.', 'error'))
}

function displayQueue() {
  const { records } = state
  const confirmed = records.filter(record => record.confirmedAt).length
  $('queue-list').innerHTML = records.map(record => `
    <button class="queue-entry" data-id="${html(record.id)}" aria-current="${record.id === state.activeId}">
      <span>${icon('file', 17)}</span><span><strong>${html(record.name)}</strong><small>${statuses[status(record)]}</small></span>
    </button>`).join('')
  $('queue-count').textContent = records.length
  $('total-count').textContent = records.filter(record => ['queued', 'running'].includes(status(record))).length
  $('review-count').textContent = records.filter(record => ['review', 'error'].includes(status(record))).length
  $('confirmed-count').textContent = confirmed
  $('export').disabled = confirmed === 0
}

function preview(record) {
  if (state.previewId === record?.id) return
  state.stopPreview?.()
  state.stopPreview = null
  if (state.previewUrl) URL.revokeObjectURL(state.previewUrl)
  $('preview').replaceChildren()
  state.previewId = record?.id
  state.previewUrl = ''
  if (!record) return
  state.previewUrl = URL.createObjectURL(record.blob)
  $('open-original').href = state.previewUrl
  if (record.mime === 'application/pdf') {
    const loading = document.createElement('p')
    loading.className = 'pdf-error'
    loading.textContent = 'Загрузка PDF…'
    $('preview').append(loading)
    const previewUrl = state.previewUrl
    import('./pdf-preview.js').then(({ mountPdf }) => {
      if (state.previewUrl !== previewUrl) return
      $('preview').replaceChildren()
      state.stopPreview = mountPdf($('preview'), record.blob)
    }).catch(() => {
      loading.textContent = 'Предпросмотр недоступен. Откройте оригинал в новой вкладке.'
    })
    return
  }
  const asset = document.createElement('img')
  asset.alt = 'Изображение исходного документа'
  asset.src = state.previewUrl
  $('preview').append(asset)
}

function input(key, title, value, options = {}) {
  const type = options.type ?? 'text'
  const mode = options.mode ?? 'text'
  return `<label class="field"><span>${title}</span><input data-field="${key}" type="${type}" inputmode="${mode}"
    value="${html(value)}" maxlength="${options.max ?? 40}" ${options.disabled ? 'disabled' : ''}></label>`
}

function displayForm(record) {
  const data = record.data
  const disabled = Boolean(record.confirmedAt || record.saving || state.running.has(record.id))
  const options = { disabled }
  const decimal = { ...options, mode: 'decimal' }
  $('document-form').innerHTML = `
    <div class="field-grid">
      <label class="field"><span>Тип</span><select data-field="type" ${disabled ? 'disabled' : ''}>
        <option value="">Выберите тип</option>
        ${Object.entries(types).map(([key, title]) => `<option value="${key}" ${data.type === key ? 'selected' : ''}>${title}</option>`).join('')}
      </select></label>
      ${input('number', 'Номер', data.number, { ...options, max: 100 })}
      ${input('date', 'Дата', data.date, { ...options, type: 'date' })}
      ${input('counterparty', 'Контрагент', data.counterparty, { ...options, max: 160 })}
      ${input('currency', 'Валюта (ISO)', data.currency, { ...options, max: 3 })}
      ${input('total', 'Итог документа', data.total, decimal)}
    </div>
    <div class="items-title"><h4>Позиции</h4>${disabled || data.items.length >= 100 ? '' : `
      <button class="button secondary" data-action="add">${icon('plus', 15)}Добавить</button>`}</div>
    <div class="items-list">${data.items.map((item, index) => {
      const field = name => `items.${index}.${name}`
      return `<fieldset class="line-item"><legend>Позиция ${index + 1}</legend>
        ${disabled ? '' : `<button class="button icon-button" data-action="remove-item" data-index="${index}" aria-label="Удалить позицию ${index + 1}">${icon('close', 15)}</button>`}
        ${input(field('name'), 'Наименование', item.name, { ...options, max: 240 })}
        <div class="item-numbers">
          ${input(field('quantity'), 'Количество', item.quantity, decimal)}
          ${input(field('price'), 'Цена', item.price, decimal)}
          ${input(field('amount'), 'Сумма', item.amount, decimal)}
        </div></fieldset>`
    }).join('')}</div>`
}

function issuesBox(title, items, tone) {
  return `<div class="issue-box ${tone}"><strong>${title}</strong><ul>${items.map(item => `<li>${html(item)}</li>`).join('')}</ul></div>`
}

function displayIssues(record) {
  const { errors, warnings, sum } = validate(record.data, record, state.records)
  const showErrors = Boolean(record.reviewed || record.sourceModel)
  const invalid = new Set(showErrors ? errors.map(issue => issue.key) : [])
  const mismatches = new Set(warnings.map(issue => issue.key))
  for (const field of $('document-form').querySelectorAll('[data-field]')) {
    if (invalid.has(field.dataset.field)) field.setAttribute('aria-invalid', 'true')
    else field.removeAttribute('aria-invalid')
    field.classList.toggle('mismatch', mismatches.has(field.dataset.field))
  }
  $('issues').innerHTML = [
    sum === null ? '' : `<p class="sum-line">Сумма позиций: <strong>${formatMoney(sum)}</strong></p>`,
    showErrors && errors.length ? issuesBox('Заполните обязательные поля', errors.map(issue => issue.message), 'error') : '',
    record.confirmedAt
      ? (record.acceptedWarnings?.length ? issuesBox('Расхождения приняты при подтверждении', record.acceptedWarnings, 'warn') : '')
      : (warnings.length ? issuesBox('Проверьте расхождения', warnings.map(issue => issue.message), 'warn') : ''),
    !errors.length && !warnings.length && !record.confirmedAt ? '<div class="issue-box ok">Проверки пройдены. Сверьте данные с оригиналом.</div>' : '',
  ].join('')
  if (record.confirmedAt) {
    $('approval').innerHTML = `<button class="button secondary" data-action="edit">Вернуть в черновик</button>`
    return
  }
  const canAccept = warnings.length && errors.length === 0
  $('approval').innerHTML = `
    ${canAccept ? `<label class="approval-check"><input id="acknowledge" type="checkbox" ${record.acknowledged ? 'checked' : ''}>
      <span>Я сверил расхождения с оригиналом и принимаю их</span></label>` : ''}
    <button class="button primary" data-action="confirm"
      ${state.running.has(record.id) || record.saving ? 'disabled' : ''}>${icon('check', 17)}Подтвердить и сохранить</button>`
}

function render() {
  displayQueue()
  const record = active()
  $('empty-view').hidden = Boolean(record)
  $('document-view').hidden = !record
  preview(record)
  if (!record) return
  const currentStatus = status(record)
  $('filename').textContent = record.name
  $('file-meta').textContent = `${fileTypes[record.mime]} · ${Math.max(1, Math.round(record.blob.size / 1024))} КБ`
  $('document-status').textContent = statuses[currentStatus]
  $('document-status').dataset.state = currentStatus
  $('recognize').disabled = !state.configured || currentStatus === 'running' || Boolean(record.confirmedAt) || record.saving
  $('recognize').title = state.configured ? '' : 'Настройте OPENROUTER_API_KEY на сервере'
  $('recognize').lastElementChild.textContent = currentStatus === 'running' ? 'Распознаётся…' : 'Распознать'
  $('remove').disabled = currentStatus === 'running' || record.saving
  const message = currentStatus === 'running' ? 'OpenRouter обрабатывает документ…'
    : record.error || (record.sourceModel ? (record.sourceMethod === 'local-ocr-openrouter' ? 'Локальный OCR → OpenRouter · ' : 'Извлечено моделью ') + record.sourceModel : '')
  note('document-note', message, record.error && currentStatus !== 'running' ? 'error' : 'info')
  $('document-note').className = 'notice'
  displayForm(record)
  displayIssues(record)
}

const extensions = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' }

async function acceptFiles(files) {
  if (!state.booted) return
  const rejected = []
  let first = null
  for (const file of files) {
    const mime = Object.hasOwn(fileTypes, file.type) ? file.type : extensions[file.name.split('.').pop().toLowerCase()]
    if (!Object.hasOwn(fileTypes, mime) || file.size === 0 || file.size > maxBytes) {
      rejected.push(file.name)
      continue
    }
    const blob = file.slice(0, file.size, mime)
    const bytes = await blob.arrayBuffer()
    if (!fileSignatureMatches(mime, new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 12)))) {
      rejected.push(file.name)
      continue
    }
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
      byte => byte.toString(16).padStart(2, '0')).join('')
    const record = {
      id: crypto.randomUUID(), name: file.name, mime, blob, hash, createdAt: Date.now(),
      status: 'queued', data: draft(),
    }
    await putRecord(record)
    state.records.unshift(record)
    first ??= record.id
  }
  if (first) state.activeId = first
  notify(rejected.length ? 'Не удалось добавить: ' + rejected.join(', ') + '. Нужен PDF или поддерживаемое изображение до 10 МБ.' : '',
    'error')
  render()
}

async function sample(key) {
  if (!state.booted || state.busySamples.has(key)) return
  state.busySamples.add(key)
  const [path, name, mime] = demo[key]
  try {
    const response = await fetch('/demo/' + path)
    if (!response.ok) throw new Error()
    await acceptFiles([new File([await response.blob()], name, { type: mime })])
  } catch {
    notify('Не удалось открыть демодокумент. Проверьте соединение и хранилище браузера.', 'error')
  } finally {
    state.busySamples.delete(key)
  }
}

async function api(path, body) {
  const response = await fetch('/api/' + path, body === undefined ? { method: 'POST' } : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error)
  return result
}

function base64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result.split(',')[1])
    reader.onerror = () => reject(new Error('Не удалось прочитать исходный файл.'))
    reader.readAsDataURL(blob)
  })
}

async function recognize(record, model) {
  state.running.add(record.id)
  render()
  try {
    const result = await api('extract', { mime: record.mime, model, content: await base64(record.blob), consent: true })
    record.data = result.document
    record.sourceModel = result.model
    record.sourceMethod = result.sourceMethod ?? null
    record.error = ''
    record.status = 'review'
    record.reviewed = true
    record.acknowledged = false
  } catch (error) {
    record.error = error instanceof TypeError ? 'Нет соединения с сервером. Повторите запрос.' : error.message
    record.status = 'error'
  } finally {
    state.running.delete(record.id)
    writeDraft(record)
    if (active() === record) render()
    else displayQueue()
  }
}

function updateField(event) {
  const field = event.target.dataset.field
  const record = active()
  if (!field || !record || record.confirmedAt || state.running.has(record.id) || record.saving) return
  const [, index, key] = field.split('.')
  if (key) record.data.items[Number(index)][key] = event.target.value
  else record.data[field] = event.target.value
  record.acknowledged = false
  if (record.status === 'queued') {
    record.status = 'review'
    displayQueue()
    $('document-status').textContent = statuses.review
    $('document-status').dataset.state = 'review'
  }
  writeDraft(record)
  displayIssues(record)
}

async function approvalAction(action) {
  const record = active()
  if (!record || record.saving || state.running.has(record.id)) return
  if (action === 'edit' && record.confirmedAt) {
    record.saving = true
    displayIssues(record)
    try {
      const updated = { ...record, saving: false, status: 'review', confirmedAt: null, acceptedWarnings: [], acknowledged: false }
      await putRecord(updated)
      Object.assign(record, updated)
    } catch {
      notify('Не удалось вернуть документ в черновик.', 'error')
    } finally {
      record.saving = false
      render()
    }
    return
  }
  if (action !== 'confirm' || record.confirmedAt) return
  record.reviewed = true
  const { errors, warnings } = validate(record.data, record, state.records)
  if (errors.length || (warnings.length && !record.acknowledged)) {
    displayIssues(record)
    $('document-form').querySelector('[aria-invalid="true"]')?.focus()
    if (!errors.length) $('acknowledge')?.focus()
    return
  }
  record.saving = true
  render()
  try {
    const updated = { ...record, saving: false, status: 'confirmed', confirmedAt: new Date().toISOString(),
      acceptedWarnings: warnings.map(issue => issue.message) }
    await putRecord(updated)
    Object.assign(record, updated)
  } catch {
    notify('Не удалось сохранить подтверждение. Черновик доступен для повторной попытки.', 'error')
  } finally {
    record.saving = false
    render()
  }
}

function initializeEvents() {
  for (const element of document.querySelectorAll('[data-icon]')) element.innerHTML = icon(element.dataset.icon)
  for (const button of document.querySelectorAll('[data-close]')) {
    button.addEventListener('click', () => $(button.dataset.close).close())
  }
  $('upload').addEventListener('click', () => $('file-input').click())
  const upload = files => acceptFiles(files).catch(() => {
    notify('Не удалось добавить файлы. Проверьте свободное место в браузере.', 'error')
    render()
  })
  $('file-input').addEventListener('change', event => {
    upload(Array.from(event.target.files))
    event.target.value = ''
  })
  const dropZone = $('drop-zone')
  dropZone.addEventListener('dragover', event => {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    dropZone.classList.add('dragging')
  })
  dropZone.addEventListener('dragleave', event => {
    if (!dropZone.contains(event.relatedTarget)) dropZone.classList.remove('dragging')
  })
  dropZone.addEventListener('drop', event => {
    event.preventDefault()
    dropZone.classList.remove('dragging')
    upload(Array.from(event.dataTransfer.files))
  })
  for (const button of document.querySelectorAll('[data-sample]')) {
    button.addEventListener('click', () => sample(button.dataset.sample))
  }
  $('start-demo').addEventListener('click', () => sample('invoice'))
  $('queue-list').addEventListener('click', event => {
    const button = event.target.closest('[data-id]')
    if (!button) return
    state.activeId = button.dataset.id
    render()
    $('queue-list').querySelector('[aria-current="true"]')?.focus()
  })
  $('document-form').addEventListener('input', updateField)
  $('document-form').addEventListener('click', event => {
    const button = event.target.closest('[data-action]')
    const record = active()
    if (!button || !record || record.confirmedAt || state.running.has(record.id) || record.saving) return
    if (button.dataset.action === 'add') record.data.items.push(blankItem())
    if (button.dataset.action === 'remove-item') record.data.items.splice(Number(button.dataset.index), 1)
    if (record.status === 'queued') record.status = 'review'
    record.acknowledged = false
    writeDraft(record)
    render()
    if (button.dataset.action === 'add') {
      $('document-form').querySelector(`[data-field="items.${record.data.items.length - 1}.name"]`)?.focus()
    }
  })
  $('approval').addEventListener('change', event => {
    if (event.target.id === 'acknowledge' && active()) active().acknowledged = event.target.checked
  })
  $('approval').addEventListener('click', event => {
    const button = event.target.closest('[data-action]')
    if (button) approvalAction(button.dataset.action)
  })
  $('remove').addEventListener('click', () => {
    $('remove-file').textContent = active().name + ' будет удалён из очереди вместе с исходником и результатом.'
    $('remove-dialog').showModal()
  })
  $('confirm-remove').addEventListener('click', async () => {
    const record = active()
    $('remove-dialog').close()
    record.saving = true
    render()
    try {
      await deleteRecord(record.id)
      state.records = state.records.filter(other => other.id !== record.id)
      if (state.activeId === record.id) state.activeId = state.records[0]?.id
      render()
    } catch {
      record.saving = false
      render()
      notify('Не удалось удалить документ.', 'error')
    }
  })
  $('open-settings').addEventListener('click', () => $('settings').showModal())
  $('models').addEventListener('change', event => {
    state.model = event.target.value
    try { localStorage.setItem('osk-model', state.model) } catch { /* selection remains active this session */ }
  })
  $('check-connection').addEventListener('click', async () => {
    $('check-connection').disabled = true
    note('connection-result', 'Проверяем ключ…')
    try {
      const result = await api('connection')
      note('connection-result', result.zeroBudget
        ? 'Ключ действителен. Остаток лимита $0. Приложение использует бесплатные модели.'
        : 'OpenRouter подтвердил подключение.')
      $('connection-state').textContent = result.zeroBudget
        ? 'OpenRouter · остаток лимита ключа $0'
        : 'OpenRouter · подключение проверено'
    } catch (error) {
      note('connection-result', error instanceof TypeError ? 'Нет соединения с сервером.' : error.message, 'error')
    } finally {
      $('check-connection').disabled = false
    }
  })
  $('recognize').addEventListener('click', () => {
    const record = active()
    $('consent-file').textContent = record.name + ' · ' + state.model
    $('overwrite-note').hidden = record.status === 'queued'
    $('consent').showModal()
  })
  $('send-document').addEventListener('click', () => {
    $('consent').close()
    if (active() && state.model) recognize(active(), state.model)
  })
  $('export').addEventListener('click', () => {
    const url = URL.createObjectURL(new Blob([exportCsv(state.records)], { type: 'text/csv;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'osk-documents.csv'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  })
}

initializeEvents()
try {
  state.records = (await listRecords()).sort((a, b) => b.createdAt - a.createdAt)
  state.activeId = state.records[0]?.id
  state.booted = true
} catch {
  $('upload').disabled = true
  $('start-demo').disabled = true
  document.querySelectorAll('[data-sample]').forEach(button => { button.disabled = true })
  notify('Хранилище браузера недоступно. Разрешите локальное сохранение и обновите страницу.', 'error')
}
render()

try {
  const response = await fetch('/api/config')
  if (!response.ok) throw new Error()
  const config = await response.json()
  state.configured = config.configured
  state.models = config.models
  let savedModel
  try { savedModel = localStorage.getItem('osk-model') } catch { /* use the default model */ }
  state.model = state.models.includes(savedModel) ? savedModel : state.models[0]
  $('models').innerHTML = state.models.map(model =>
    `<option ${model === state.model ? 'selected' : ''}>${html(model)}</option>`).join('')
  $('connection-state').textContent = state.configured
    ? 'OpenRouter · ключ настроен'
    : 'OpenRouter · нужен API-ключ для распознавания'
  // Preserve focus and pending input if a file was already opened while loading the settings.
  if (active()) {
    $('recognize').disabled = !state.configured || Boolean(active().confirmedAt)
    $('recognize').title = state.configured ? '' : 'Настройте OPENROUTER_API_KEY на сервере'
  }
} catch {
  $('connection-state').textContent = 'OpenRouter · настройки временно недоступны'
}
