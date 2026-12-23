const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const http = require('node:http')
const { join, resolve, extname, sep } = require('node:path')
const { once } = require('node:events')
const { chromium } = require(process.env.OSK_PLAYWRIGHT_MODULE || 'playwright')

// Model the repository subpath used by GitHub Project Pages, never a backend API.
const basePath = '/osk-ai-documents/'
const root = resolve('docs')
const mime = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.mjs':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.svg':'image/svg+xml', '.png':'image/png', '.pdf':'application/pdf', '.wasm':'application/wasm', '.bcmap':'application/octet-stream', '.ttf':'font/ttf', '.pfb':'application/octet-stream' }
const field = (page, key) => page.locator(`[data-field="${key}"]`)
const preparedButton = page => page.getByRole('button', { name: 'Подставить демоданные' })
const choose = async (page, key) => {
  await page.locator(`[data-sample="${key}"]`).click()
  await page.locator(key === 'delivery' ? '#preview img' : '#preview canvas').waitFor()
  if (key !== 'delivery') {
    const canvas = page.locator('#preview canvas')
    const dark = await canvas.evaluate(c => {
      const p = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
      let count = 0
      for (let i = 0; i < p.length; i += 4) if (p[i] < 130 && p[i + 3] > 200) count++
      return count
    })
    assert.ok(dark > 1000, 'PDF should contain rendered ink, not a blank canvas')
  }
}
const populate = async page => {
  await preparedButton(page).click()
  await page.getByText('Это не результат живого распознавания.', { exact: false }).waitFor()
  await page.getByRole('button', {name:'Подставить',exact:true}).click()
  await page.locator('#document-note').getByText(/не живой AI/).waitFor()
}
async function main() {
  const server = http.createServer(async (req, res) => {
    try {
      const path = new URL(req.url, 'http://localhost').pathname
      if (!path.startsWith(basePath) || req.method !== 'GET') throw new Error('not found')
      const local = resolve(root, decodeURIComponent(path.slice(basePath.length)) || 'index.html')
      if (!local.startsWith(root + sep)) throw new Error('not found')
      const data = await fs.readFile(local)
      res.writeHead(200, {'Content-Type':mime[extname(local)] || 'application/octet-stream'})
      res.end(data)
    } catch { res.writeHead(404); res.end() }
  })
  server.listen(0, '127.0.0.1'); await once(server,'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  const url = origin + basePath
  let browser
  const unexpected = [], errors = []
  const checkPage = async page => {
    page.on('pageerror', err => errors.push(err.message))
    page.on('response', r => { if (!r.ok()) unexpected.push(r.status() + ' ' + r.url()) })
    await page.route('**/*', route => {
      const request = route.request()
      if (!request.url().startsWith(url) || request.method() !== 'GET' || request.url().includes('/api/')) {
        unexpected.push(request.method() + ' ' + request.url()); return route.abort()
      }
      return route.continue()
    })
    await page.goto(url)
    await page.getByText('Локальный сценарий · AI не подключён', {exact:true}).waitFor()
    assert.equal(await page.locator('#upload').isDisabled(),true)
    assert.equal(await page.locator('#file-input').isDisabled(),true)
    assert.equal(await page.locator('.brand-mark').evaluate(async img=>{await img.decode();return img.naturalWidth}),64)
    assert.equal(await page.locator('link[rel=icon]').getAttribute('href'),'./osk-logo.svg')
  }
  try {
    browser = await chromium.launch({executablePath:process.env.OSK_CHROME_PATH})
    const desktop = await browser.newPage({viewport:{width:1440,height:1080},acceptDownloads:true})
    await checkPage(desktop)
    await desktop.getByRole('button',{name:'О сценарии'}).click()
    await desktop.getByText(/Подготовленные значения не получены живым AI/).waitFor()
    await desktop.getByRole('button',{name:'Готово'}).click()
    await choose(desktop,'invoice')
    assert.equal(await field(desktop,'number').inputValue(),'')
    await preparedButton(desktop).click(); await desktop.getByRole('button',{name:'Отмена',exact:true}).click()
    assert.equal(await field(desktop,'number').inputValue(),'')
    await populate(desktop)
    assert.equal(await field(desktop,'number').inputValue(),'OSK-1042')
    assert.equal(await field(desktop,'total').inputValue(),'13400.00')
    assert.equal(await desktop.locator('.issue-box.warn li').count(),0)
    await desktop.getByRole('button',{name:'Подтвердить и сохранить'}).click()
    await desktop.locator('#document-status').getByText('Подтверждён',{exact:true}).waitFor()
    await choose(desktop,'delivery'); await populate(desktop)
    assert.equal(await field(desktop,'number').inputValue(),'ND-0083')
    assert.equal(await desktop.locator('.issue-box.warn li').count(),2)
    if(process.env.OSK_SCREENSHOTS) await desktop.screenshot({path:'docs/portfolio-desktop.png',fullPage:true,animations:'disabled'})
    await desktop.getByRole('button',{name:'Подтвердить и сохранить'}).click()
    assert.equal(await desktop.locator('#document-status').textContent(),'На проверке')
    await desktop.locator('#acknowledge').check()
    await desktop.getByRole('button',{name:'Подтвердить и сохранить'}).click()
    await desktop.locator('#document-status').getByText('Подтверждён',{exact:true}).waitFor()
    await choose(desktop,'incomplete'); await populate(desktop)
    await desktop.getByRole('button',{name:'Подтвердить и сохранить'}).click()
    await desktop.getByText('Укажите дату документа.',{exact:true}).waitFor()
    assert.equal(await field(desktop,'date').getAttribute('aria-invalid'),'true')
    await desktop.reload(); await desktop.locator('#confirmed-count').getByText('2',{exact:true}).waitFor()
    const pending = desktop.waitForEvent('download'); await desktop.getByRole('button',{name:'Экспорт CSV'}).click()
    const download=await pending; assert.equal(download.suggestedFilename(),'osk-documents-demo.csv')
    const csv=await fs.readFile(await download.path(),'utf8'); assert.match(csv,/OSK-1042/);assert.match(csv,/ND-0083/);assert.doesNotMatch(csv,/OSK-1043/);assert.equal(csv.trimEnd().split('\r\n').length,5)
    const mobile=await browser.newPage({viewport:{width:390,height:844},isMobile:true,deviceScaleFactor:1,hasTouch:true})
    await checkPage(mobile); await choose(mobile,'delivery'); await populate(mobile)
    assert.equal(await mobile.locator('.issue-box.warn li').count(),2)
    assert.equal(await mobile.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
    if(process.env.OSK_SCREENSHOTS) await mobile.screenshot({path:'docs/portfolio-mobile.png',fullPage:true,animations:'disabled'})
    assert.deepEqual(errors,[]); assert.deepEqual(unexpected,[])
    console.log('PASS: repository subpath; all three synthetic documents; actual PDF/image previews; prepared-data consent/cancel/review; checks and acknowledgement; missing date; persistence; CSV 4 rows; mobile; no API/external/non-GET requests.')
  } finally { await browser?.close(); server.close() }
}
main().catch(e=>{console.error(e);process.exitCode=1})
