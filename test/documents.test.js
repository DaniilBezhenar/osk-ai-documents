import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { draft, exportCsv, normalizeModel, validate } from '../public/documents.js'

const fixtures = JSON.parse(await readFile(new URL('fixtures.json', import.meta.url), 'utf8'))
for (const item of fixtures) {
  test('сверка: ' + item.name, () => {
    const { errors, warnings } = validate(item.expected)
    assert.deepEqual([...errors.map(issue => issue.key), ...warnings.map(issue => issue.code)], item.issues)
  })
}

test('точная арифметика, округление половины копейки, несуществующая дата и неполные строки', () => {
  const data = { ...fixtures[0].expected, date: '2026-02-29', total: '0,31',
    items: [{ name: 'Test', quantity: '0,500', price: '0,61', amount: '0,31' }] }
  assert.deepEqual(validate(data).errors.map(issue => issue.key), ['date'])
  assert.deepEqual(validate(data).warnings, [])
  data.items[0].amount = ''
  assert.equal(validate(data).sum, null)
  assert.equal(validate(data).warnings.length, 0)
  assert.ok(validate(draft()).errors.length > 0)
})

test('дубликат по реквизитам или байтам, текущая запись исключена', () => {
  const first = { id: 'a', name: 'original', hash: 'same', data: fixtures[0].expected }
  const reupload = { ...first, id: 'b', data: draft() }
  assert.deepEqual(validate(first.data, first, [first]).warnings, [])
  assert.equal(validate(reupload.data, reupload, [first]).warnings[0].code, 'duplicate')
  const similar = { ...first.data, number: '  osk-1042 ', counterparty: 'demo  NORTH supply' }
  assert.equal(validate(similar, { id: 'c', hash: 'different' }, [first]).warnings[0].code, 'duplicate')
})

test('неизвестные значения остаются пустыми, неподдерживаемый ответ отклоняется', () => {
  const data = normalizeModel({ ...fixtures[0].expected, date: null, total: 'не указан', items: [{ quantity: null }] })
  assert.equal(data.date, '')
  assert.equal(data.total, '')
  assert.deepEqual(data.items, [{ name: '', quantity: '', price: '', amount: '' }])
  assert.equal(normalizeModel({ unexpected: 'text' }), null)
})

test('CSV выгружает только подтверждённые записи, экранирует поля и текстовые формулы', () => {
  const ready = { name: '=2+2.pdf', data: fixtures[0].expected,
    confirmedAt: '2026-12-22T00:00:00.000Z', acceptedWarnings: ['Принято "вручную"; тест'] }
  const csv = exportCsv([ready, { name: 'draft.pdf', data: fixtures[1].expected }])
  assert.equal(csv[0], '\uFEFF')
  assert.match(csv, /"'=2\+2.pdf"/)
  assert.match(csv, /"Принято ""вручную""; тест"/)
  assert.match(csv, /"13400,00"/)
  assert.doesNotMatch(csv, /draft\.pdf/)
  assert.equal(csv.trimEnd().split('\r\n').length, 3)
})
