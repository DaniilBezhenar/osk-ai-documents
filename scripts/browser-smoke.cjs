const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const { once } = require('node:events')
const { chromium } = require(process.env.OSK_PLAYWRIGHT_MODULE || 'playwright')
const { resolve } = require('node:path')

const field = (page, key) => page.locator('[data-field="' + key + '"]')

async function fill(page, data) {
  await field(page, 'type').selectOption(data.type)
  for (const [key, value] of Object.entries(data)) {
    if (key !== 'type' && key !== 'items') await field(page, key).fill(value)
  }
  for (const [index, item] of data.items.entries()) {
    if (index) await page.getByRole('button', { name: 'Добавить', exact: true }).click()
    for (const [key, value] of Object.entries(item)) await field(page, 'items.' + index + '.' + key).fill(value)
  }
}

async function main() {
  const fixtures = JSON.parse(await fs.readFile('test/fixtures.json', 'utf8'))
  const { appServer } = await import('../src/server.js')
  const { config } = await import('../src/openrouter.js')
  const settings = config({ OPENROUTER_API_KEY: 'test-key' })
  const [, fallbackModel] = settings.models
  const baseline = appServer({ ...settings, key: '' })
  baseline.listen(0, '127.0.0.1')
  await once(baseline, 'listening')
  const origin = 'http://127.0.0.1:' + baseline.address().port
  let upstreamRequests = 0
  const simulated = appServer(settings, async (url, options) => {
    if (url.endsWith('/key')) return Response.json({ data: {} })
    upstreamRequests += 1
    const request = JSON.parse(options.body)
    assert.equal(request.model, settings.models[0])
    assert.equal(request.models[0], fallbackModel)
    if (upstreamRequests === 1) return Response.json({
      error: { metadata: { provider_name: 'test' } },
    }, { status: 429 })
    return Response.json({ model: fallbackModel, choices: [
      { message: { content: JSON.stringify(fixtures[0].expected) } },
    ] })
  })
  simulated.listen(0, '127.0.0.1')
  await once(simulated, 'listening')
  const simulatedOrigin = 'http://127.0.0.1:' + simulated.address().port
  let browser
  try {
    browser = await chromium.launch({ executablePath: process.env.OSK_CHROME_PATH })
    const page = await browser.newPage({ viewport: { width: 1440, height: 1080 }, acceptDownloads: true })
    const errors = []
    const consoleErrors = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()) })
    await page.goto(origin)
    await page.locator('#connection-state').getByText(/нужен API-ключ/).waitFor()
    await page.getByRole('button', { name: 'Открыть демосчёт' }).waitFor()
    if (process.env.OSK_SCREENSHOTS) await page.screenshot({ path: 'docs/demo-empty.png' })
    await page.getByRole('button', { name: 'Настройки AI' }).click()
    await page.getByRole('button', { name: 'Проверить подключение' }).click()
    await page.locator('#connection-result').getByText(/Добавьте OPENROUTER_API_KEY/).waitFor()
    await page.getByRole('button', { name: 'Готово' }).click()
    await page.getByRole('button', { name: 'Открыть демосчёт' }).click()
    await page.locator('#filename').getByText(/OSK-1042/).waitFor()
    await page.locator('#preview canvas').waitFor()
    assert.ok(await page.locator('#preview canvas').evaluate(canvas => {
      const px = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
      let dark = 0
      for (let i = 0; i < px.length; i += 4) {
        if (px[i] < 130 && px[i + 3] > 200) dark++
      }
      return dark > 1000
    }))
    assert.equal(await page.locator('#open-original').getAttribute('href').then(s => s.startsWith('blob:')), true)

    await fill(page, fixtures[0].expected)
    await page.locator('#issues').getByText(/Проверки пройдены/).waitFor()
    if (process.env.OSK_SCREENSHOTS) await page.screenshot({ path: 'docs/demo-pdf.png', fullPage: true })
    await page.getByRole('button', { name: 'Подтвердить и сохранить' }).click()
    await page.locator('#document-status').getByText('Подтверждён', { exact: true }).waitFor()

    await page.locator('[data-sample="delivery"]').click()
    await page.locator('#filename').getByText(/ND-0083/).waitFor()
    assert.equal(await page.locator('#preview img').evaluate(img => img.decode().then(() => img.naturalWidth)), 397)
    await fill(page, fixtures[1].expected)
    assert.equal(await page.locator('.issue-box.warn li').count(), 2)
    await page.getByRole('button', { name: 'Подтвердить и сохранить' }).click()
    assert.equal(await page.locator('#document-status').textContent(), 'На проверке')
    if (process.env.OSK_SCREENSHOTS) await page.screenshot({ path: 'docs/demo-review.png', fullPage: true })
    await page.locator('#acknowledge').check()
    await page.getByRole('button', { name: 'Подтвердить и сохранить' }).click()
    await page.locator('#document-status').getByText('Подтверждён', { exact: true }).waitFor()

    await page.locator('[data-sample="incomplete"]').click()
    await page.locator('#filename').getByText(/OSK-1043/).waitFor()
    await fill(page, fixtures[2].expected)
    await page.getByRole('button', { name: 'Подтвердить и сохранить' }).click()
    await page.getByText('Укажите дату документа.', { exact: true }).waitFor()
    assert.equal(await field(page, 'date').getAttribute('aria-invalid'), 'true')

    await page.locator('#file-input').setInputFiles(resolve('output/pdf/invoice.pdf'))
    await page.locator('#filename').getByText('invoice.pdf', { exact: true }).waitFor()
    await page.getByText(/Возможный дубликат/).waitFor()
    await page.locator('#file-input').setInputFiles({ name: 'invalid.txt', mimeType: 'text/plain', buffer: Buffer.from('test') })
    await page.locator('#notice').getByText(/invalid.txt/).waitFor()

    await page.reload()
    await page.locator('#confirmed-count').getByText('2', { exact: true }).waitFor()
    const download = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Экспорт CSV' }).click()
    const csv = await fs.readFile(await (await download).path(), 'utf8')
    assert.match(csv, /OSK-1042/)
    assert.match(csv, /ND-0083/)
    assert.match(csv, /расходится с итогом/)
    assert.doesNotMatch(csv, /OSK-1043/)
    assert.equal(csv.trimEnd().split('\r\n').length, 5)

    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, deviceScaleFactor: 1, hasTouch: true })
    await mobile.goto(origin)
    await mobile.locator('[data-sample="delivery"]').click()
    await mobile.locator('#preview img').waitFor()
    assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    assert.deepEqual(errors, [])
    const aiPage = await browser.newPage({ viewport: { width: 1440, height: 1080 } })
    await aiPage.goto(simulatedOrigin)
    await aiPage.getByRole('button', { name: 'Открыть демосчёт' }).click()
    await aiPage.locator('#preview canvas').waitFor()
    await field(aiPage, 'number').fill('local edits')
    await aiPage.getByRole('button', { name: 'Распознать', exact: true }).click()
    await aiPage.getByRole('button', { name: 'Отмена', exact: true }).click()
    assert.equal(upstreamRequests, 0)
    await aiPage.getByRole('button', { name: 'Распознать', exact: true }).click()
    await aiPage.getByRole('button', { name: 'Отправить', exact: true }).click()
    await aiPage.getByText(/Провайдер бесплатной модели временно ограничил запросы/).waitFor()
    assert.equal(await field(aiPage, 'number').inputValue(), 'local edits')
    await aiPage.getByRole('button', { name: 'Распознать', exact: true }).click()
    await aiPage.getByRole('button', { name: 'Отправить', exact: true }).click()
    await aiPage.getByText('Извлечено моделью ' + fallbackModel, { exact: true }).waitFor()
    assert.equal(await field(aiPage, 'number').inputValue(), 'OSK-1042')
    assert.equal(upstreamRequests, 2)

    console.log('Passed: 3 fixtures, connection settings, PDF and image previews, arithmetic, warning acknowledgement, missing date, duplicate, rejected upload, persistence, CSV, mobile layout and consent/error/retry with a simulated provider.')
    console.log({ consoleErrors })
  } finally {
    await browser?.close()
    baseline.close()
    simulated.close()
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
