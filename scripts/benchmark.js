import { readFile } from 'node:fs/promises'
import { config, extract } from '../src/openrouter.js'
import { draft, validate } from '../public/documents.js'

const settings = config()
const model = process.argv[2] ?? settings.models[0]
if (!settings.key || !settings.models.includes(model)) {
  console.error('Укажите OPENROUTER_API_KEY и модель из OPENROUTER_MODELS. Запросов не было.')
  process.exit(1)
}

const fixtures = JSON.parse(await readFile(new URL('../test/fixtures.json', import.meta.url), 'utf8'))
const reports = []
const decimals = new Set(['total', 'quantity', 'price', 'amount'])

function comparable(key, value) {
  const text = String(value ?? '').normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase()
  return decimals.has(key) && text ? Number(text) : text
}

function compare(expected, received) {
  const mismatches = []
  let fields = 0
  const compareFields = (reference, result, prefix) => {
    for (const [key, value] of Object.entries(reference)) {
      if (key === 'items') continue
      fields += 1
      if (comparable(key, value) !== comparable(key, result?.[key])) mismatches.push(prefix + key)
    }
  }
  compareFields(expected, received, '')
  for (let index = 0; index < Math.max(expected.items.length, received.items.length); index += 1) {
    compareFields(expected.items[index] ?? received.items[index],
      expected.items[index] ? received.items[index] : null, `items.${index + 1}.`)
  }
  return { fields, matched: fields - mismatches.length, mismatches }
}

for (const item of fixtures) {
  const content = (await readFile(new URL('../' + item.file, import.meta.url))).toString('base64')
  const started = performance.now()
  try {
    const result = await extract({ consent: true, mime: item.mime, content, model }, settings)
    const { errors, warnings } = validate(result.document)
    const found = [...errors.map(issue => issue.key), ...warnings.map(issue => issue.code)]
    const expected = [...item.issues]
    const missed = expected.filter(code => {
      const match = found.indexOf(code)
      if (match < 0) return true
      found.splice(match, 1)
      return false
    })
    const scores = compare(item.expected, result.document)
    reports.push({ fixture: item.name, model: result.model, ms: Math.round(performance.now() - started),
      ...scores, expectedIssues: expected.length, detectedIssues: expected.length - missed.length,
      missedIssues: missed, extraIssues: found })
  } catch (error) {
    const { fields } = compare(item.expected, draft())
    reports.push({ fixture: item.name, ms: Math.round(performance.now() - started),
      fields, matched: 0, expectedIssues: item.issues.length, detectedIssues: 0, error: error.message })
  }
}
const sum = key => reports.reduce((total, report) => total + report[key], 0)
console.log(JSON.stringify({ requestedModel: model, completed: reports.filter(item => !item.error).length,
  fields: sum('fields'), matched: sum('matched'), expectedIssues: sum('expectedIssues'),
  detectedIssues: sum('detectedIssues'), reports }, null, 2))
if (reports.some(report => report.error)) process.exitCode = 1
