export const maxBytes = 10 * 1024 * 1024
export const fileTypes = {
  'application/pdf': 'PDF',
  'image/png': 'PNG',
  'image/jpeg': 'JPEG',
  'image/webp': 'WEBP',
}

const signatures = {
  'application/pdf': [37, 80, 68, 70, 45],
  'image/png': [137, 80, 78, 71, 13, 10, 26, 10],
  'image/jpeg': [255, 216, 255],
  'image/webp': [82, 73, 70, 70, null, null, null, null, 87, 69, 66, 80],
}

export function fileSignatureMatches(mime, bytes) {
  if (!Object.hasOwn(signatures, mime)) return false
  const signature = signatures[mime]
  return bytes.length >= signature.length && signature.every((byte, index) => byte === null || bytes[index] === byte)
}

export const types = { invoice: 'Счёт', delivery: 'Накладная' }
export const blankItem = () => ({ name: '', quantity: '', price: '', amount: '' })
export const draft = () => ({
  type: '', number: '', date: '', counterparty: '', currency: '', total: '',
  items: [blankItem()],
})

function clean(value, maxLength) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : ''
}

function decimalText(value) {
  const raw = typeof value === 'number' && Number.isFinite(value) ? String(value) : clean(value, 40)
  return raw.replace(/[ \u00a0\u202f]/g, '').replace(',', '.')
}

function scaled(value, places) {
  const match = /^(\d{1,12})(?:\.(\d{1,3}))?$/.exec(decimalText(value))
  if (!match || (match[2]?.length ?? 0) > places) return null
  return BigInt(match[1] + (match[2] ?? '').padEnd(places, '0'))
}

export function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false
  const date = new Date(value + 'T00:00:00Z')
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function normalizeModel(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  const keys = ['type', 'number', 'date', 'counterparty', 'currency', 'total', 'items']
  if (!keys.every(key => Object.hasOwn(data, key))) return null
  if (!Array.isArray(data.items) || data.items.length > 100) return null
  if (data.items.some(item => !item || typeof item !== 'object' || Array.isArray(item))) return null
  const items = data.items.map(item => ({
    name: clean(item.name, 240),
    quantity: scaled(item.quantity, 3) === null ? '' : decimalText(item.quantity),
    price: scaled(item.price, 2) === null ? '' : decimalText(item.price),
    amount: scaled(item.amount, 2) === null ? '' : decimalText(item.amount),
  }))
  return {
    type: Object.hasOwn(types, data.type) ? data.type : '',
    number: clean(data.number, 100),
    date: validDate(data.date) ? data.date : '',
    counterparty: clean(data.counterparty, 160),
    currency: /^[A-Z]{3}$/.test(data.currency) ? data.currency : '',
    total: scaled(data.total, 2) === null ? '' : decimalText(data.total),
    items: items.length ? items : [blankItem()],
  }
}

function identity(data) {
  if (!data.type || !data.number.trim() || !data.counterparty.trim() || !validDate(data.date)) return ''
  return JSON.stringify([data.type, data.number, data.date, data.counterparty].map(value =>
    value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase()))
}

export function formatMoney(cents) {
  return (cents / 100n).toString() + ',' + (cents % 100n).toString().padStart(2, '0')
}

export function validate(data, record, records = []) {
  const errors = []
  const warnings = []
  const required = (key, valid, message) => {
    if (!valid) errors.push({ key, message })
  }
  required('type', Object.hasOwn(types, data.type), 'Укажите тип документа.')
  required('number', data.number.trim(), 'Укажите номер документа.')
  required('date', validDate(data.date), 'Укажите дату документа.')
  required('counterparty', data.counterparty.trim(), 'Укажите контрагента.')
  required('currency', /^[A-Z]{3}$/.test(data.currency.trim().toUpperCase()), 'Укажите код валюты из трёх букв.')
  const total = scaled(data.total, 2)
  required('total', total !== null, 'Укажите итог с точностью до двух знаков.')
  required('items', data.items.length, 'Добавьте хотя бы одну позицию.')
  let sum = 0n
  let complete = data.items.length > 0
  for (const [index, item] of data.items.entries()) {
    const quantity = scaled(item.quantity, 3)
    const price = scaled(item.price, 2)
    const amount = scaled(item.amount, 2)
    const key = field => `items.${index}.${field}`
    const label = `Позиция ${index + 1}`
    required(key('name'), item.name.trim(), `${label}: укажите наименование.`)
    required(key('quantity'), quantity !== null && quantity > 0n, `${label}: укажите количество больше нуля.`)
    required(key('price'), price !== null, `${label}: укажите цену.`)
    required(key('amount'), amount !== null, `${label}: укажите сумму.`)
    if (amount === null) complete = false
    else sum += amount
    if (quantity !== null && quantity > 0n && price !== null && amount !== null) {
      const expected = (quantity * price + 500n) / 1000n
      if (expected !== amount) warnings.push({
        key: key('amount'), code: 'line_amount', message: `${label}: количество × цена = ${formatMoney(expected)}, в строке ${formatMoney(amount)}.`,
      })
    }
  }
  if (complete && total !== null && sum !== total) warnings.push({
    key: 'total', code: 'document_total', message: `Сумма позиций ${formatMoney(sum)} расходится с итогом ${formatMoney(total)}.`,
  })
  const signature = identity(data)
  const duplicate = records.find(other => other.id !== record?.id && (
    (record?.hash && record.hash === other.hash) || (signature && signature === identity(other.data))
  ))
  if (duplicate) warnings.push({
    key: '', code: 'duplicate', message: `Возможный дубликат: ${duplicate.name}.`,
  })
  return { errors, warnings, sum: complete ? sum : null }
}

function cell(value) {
  const text = String(value ?? '')
  const safe = /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/u.test(text) ? "'" + text : text
  return '"' + safe.replaceAll('"', '""') + '"'
}

export function exportCsv(records) {
  const header = ['Файл', 'Тип', 'Номер', 'Дата', 'Контрагент', 'Валюта', 'Итог документа',
    'Позиция', 'Количество', 'Цена', 'Сумма позиции', 'Подтверждён', 'Принятые расхождения']
  const rows = records.filter(record => record.confirmedAt).flatMap(record => {
    const data = record.data
    return data.items.map(item => [record.name, types[data.type], data.number, data.date, data.counterparty,
      data.currency.toUpperCase().trim(), decimalText(data.total).replace('.', ','),
      item.name, decimalText(item.quantity).replace('.', ','), decimalText(item.price).replace('.', ','),
      decimalText(item.amount).replace('.', ','), record.confirmedAt, (record.acceptedWarnings ?? []).join(' | ')])
  })
  return '\uFEFF' + [header, ...rows].map(row => row.map(cell).join(';')).join('\r\n') + '\r\n'
}
