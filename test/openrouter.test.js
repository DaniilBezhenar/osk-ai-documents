import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { checkConnection, config, extract } from '../src/openrouter.js'

const settings = config({ OPENROUTER_API_KEY: 'test-key' })
const fixtures = JSON.parse(await readFile(new URL('fixtures.json', import.meta.url), 'utf8'))
async function input(item) {
  const buf = await readFile(new URL('../' + item.file, import.meta.url))
  return { model: settings.models[0], mime: item.mime, content: buf.toString('base64'), consent: true }
}

for (const item of fixtures.slice(0, 2)) {
  test('контракт OpenRouter: ' + item.mime, async () => {
    const file = await input(item)
    const result = await extract(file, settings, async (url, options) => {
      assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions')
      assert.equal(options.headers.Authorization, 'Bearer test-key')
      const data = JSON.parse(options.body)
      const part = data.messages[1].content[1]
      assert.equal(data.model, file.model)
      assert.deepEqual(data.models, settings.models.slice(1, 4))
      assert.ok([data.model, ...data.models].every(id => id.endsWith(':free')))
      if (item.mime === 'application/pdf') {
        assert.equal(part.file.file_data, 'data:' + file.mime + ';base64,' + file.content)
        assert.deepEqual(data.plugins, [{ id: 'file-parser', pdf: { engine: 'cloudflare-ai' } }])
      } else {
        assert.equal(part.image_url.url, 'data:' + file.mime + ';base64,' + file.content)
        assert.equal(data.plugins, undefined)
      }
      return Response.json({ model: settings.models[0],
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(item.expected) } }] })
    })
    assert.deepEqual(result.document, item.expected)
  })
}

test('при отсутствии согласия, ключа или валидной сигнатуры сеть не вызывается', async () => {
  const file = await input(fixtures[0])
  const never = async () => assert.fail('Unexpected provider request')
  await assert.rejects(extract({ ...file, consent: false }, settings, never), { status: 400 })
  await assert.rejects(extract(file, { ...settings, key: '' }, never), { status: 503 })
  await assert.rejects(extract({ ...file, mime: 'image/png' }, settings, never), { status: 415 })
})

test('ошибки авторизации, бюджета, лимита, сети и некорректного ответа', async () => {
  const file = await input(fixtures[0])
  for (const status of [401, 402, 429]) {
    const simulate = async () => Response.json({ error: 'private upstream detail' }, { status })
    await assert.rejects(extract(file, settings, simulate), error =>
      error.status === status && !error.message.includes('private upstream detail'))
  }
  await assert.rejects(extract(file, settings, async () =>
    Response.json({ error: { message: 'Key limit exceeded (total limit)' } }, { status: 403 })), { status: 402 })
  await assert.rejects(extract(file, settings, async () =>
    Response.json({ error: { message: 'Provider forbidden' } }, { status: 403 })), { status: 403 })
  await assert.rejects(extract(file, settings, async () => { throw new TypeError('network') }), { status: 502 })
  await assert.rejects(extract(file, settings, async () =>
    Response.json({ choices: [{ message: { content: 'Invalid response' } }] })), { status: 422 })
})

test('проверка ключа не отправляет файл', async () => {
  const connected = await checkConnection(settings, async (url, options) => {
    assert.equal(url, 'https://openrouter.ai/api/v1/key')
    assert.equal(options.method, 'GET')
    assert.equal(options.body, undefined)
    return Response.json({ data: { label: 'test key', limit_remaining: 0 } })
  })
  assert.deepEqual(connected, { connected: true, zeroBudget: true })
})

test('платные или текстовые модели исключены даже при ручной настройке', async () => {
  const vision = settings.models[0]
  const paid = 'google/gemini-3.1-flash-lite'
  const textOnly = 'openrouter/example-text:free'
  const filtered = config({ OPENROUTER_MODELS: [paid, vision, textOnly].join(',') })
  assert.deepEqual(filtered.models, [vision])
  const file = await input(fixtures[0])
  for (const model of [paid, textOnly]) {
    await assert.rejects(extract({ ...file, model }, { ...settings, models: [model] },
      async () => assert.fail('Unexpected provider request')), { status: 400 })
  }
})

test('429 провайдера отличается от общего лимита, ответ не содержит деталей провайдера', async () => {
  const file = await input(fixtures[0])
  const error = { code: 429, message: 'Provider returned error', metadata: { provider_name: 'example', raw: 'private' } }
  await assert.rejects(extract(file, settings, async () => Response.json({ error }, {
    status: 429, headers: { 'Retry-After': '8' },
  })), {
    status: 429,
    message: 'Провайдер бесплатной модели временно ограничил запросы. Повторите через 8 сек. или выберите другую бесплатную модель.',
  })
  await assert.rejects(extract(file, settings, async () =>
    Response.json({ choices: [{ error }] })), { status: 429 })
})

test('пустое распознавание считается ошибкой и не заменяет черновик', async () => {
  const file = await input(fixtures[0])
  const empty = { type: null, number: null, date: null, counterparty: null, currency: null, total: null, items: [] }
  await assert.rejects(extract(file, settings, async () => Response.json({
    choices: [{ message: { content: JSON.stringify(empty) } }],
  })), { status: 422, message: /не прочитала ни одного поля/ })
})


test('резерв для изображения: локальный OCR → бесплатная модель с текстом', async () => {
  const item = fixtures[1]
  const file = await input(item)
  const text = 'Delivery note | ND-0083\nStorage box | 4 | 950.00 | 3650.00'
  let requests = 0, ocrCalls = 0
  const result = await extract(file, settings, async (_url, options) => {
    const data = JSON.parse(options.body)
    assert.ok([data.model, ...data.models].every(id => id.endsWith(':free')))
    if (++requests === 1) {
      assert.equal(data.messages[1].content[1].type, 'image_url')
      return Response.json({ error: { code: 502 } }, { status: 502 })
    }
    assert.ok(data.messages[1].content.includes(text))
    assert.ok(!JSON.stringify(data).includes(file.content))
    assert.equal(data.plugins, undefined)
    return Response.json({ model: settings.models[0], choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(item.expected) } }] })
  }, async bytes => { ocrCalls++; assert.deepEqual(bytes, Buffer.from(file.content, 'base64')); return text })
  assert.equal(requests, 2)
  assert.equal(ocrCalls, 1)
  assert.equal(result.sourceMethod, 'local-ocr-openrouter')
  assert.deepEqual(result.document, item.expected)
})

test('общий лимит и ошибки ключа не запускают OCR и дополнительные запросы', async () => {
  const file = await input(fixtures[1])
  for (const status of [401, 402, 403, 429]) {
    let requests = 0
    await assert.rejects(extract(file, settings, async () => {
      requests++
      return Response.json({ error: { code: status } }, { status })
    }, async () => assert.fail('OCR must not run')), { status })
    assert.equal(requests, 1)
  }
})

test('если локальный OCR недоступен, сохраняется исходная ошибка модели', async () => {
  const file = await input(fixtures[1])
  let requests = 0
  await assert.rejects(extract(file, settings, async () => {
    requests++
    return Response.json({ error: { code: 502 } }, { status: 502 })
  }, async () => null), { status: 502 })
  assert.equal(requests, 1)
})
