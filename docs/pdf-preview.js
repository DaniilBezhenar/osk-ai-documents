import { getDocument, GlobalWorkerOptions } from './vendor/pdfjs/pdf.min.mjs'

const assetRoot = new URL('./vendor/pdfjs/', import.meta.url).href
GlobalWorkerOptions.workerSrc = assetRoot + 'pdf.worker.min.mjs'

export function mountPdf(container, blob) {
  let loading
  let painting
  let closed = false
  let pageNumber = 1
  const label = document.createElement('span')
  label.textContent = 'Загрузка PDF…'
  label.role = 'status'
  const controls = document.createElement('div')
  controls.className = 'pdf-controls'
  const previous = document.createElement('button')
  previous.textContent = '←'
  previous.setAttribute('aria-label', 'Предыдущая страница')
  previous.className = 'button secondary'
  const next = document.createElement('button')
  next.textContent = '→'
  next.setAttribute('aria-label', 'Следующая страница')
  next.className = 'button secondary'
  previous.disabled = next.disabled = true
  controls.append(previous, label, next)
  container.append(controls)

  function unavailable(error) {
    if (closed) return
    const hint = document.createElement('p')
    hint.className = 'pdf-error'
    hint.textContent = error?.name === 'PasswordException'
      ? 'PDF защищён паролем. Откройте оригинал в новой вкладке.'
      : 'Предпросмотр недоступен. Откройте оригинал в новой вкладке.'
    container.replaceChildren(hint)
  }

  async function paint(pdf) {
    previous.disabled = next.disabled = true
    try {
      const page = await pdf.getPage(pageNumber)
      if (closed) return
      const natural = page.getViewport({ scale: 1 })
      const scale = Math.min(1400 / Math.max(natural.width, natural.height), 2)
      const viewport = page.getViewport({ scale })
      const canvas = document.createElement('canvas')
      canvas.width = Math.ceil(viewport.width)
      canvas.height = Math.ceil(viewport.height)
      canvas.setAttribute('role', 'img')
      canvas.setAttribute('aria-label', 'PDF, страница ' + pageNumber)
      painting = page.render({ canvas, viewport })
      await painting.promise
      if (closed) return
      container.replaceChildren(controls, canvas)
      label.textContent = `${pageNumber} / ${pdf.numPages}`
      previous.disabled = pageNumber === 1
      next.disabled = pageNumber === pdf.numPages
    } catch (error) {
      unavailable(error)
    }
  }

  async function open() {
    try {
      const data = await blob.arrayBuffer()
      if (closed) return
      loading = getDocument({
        data, isEvalSupported: false,
        cMapUrl: assetRoot + 'cmaps/',
        standardFontDataUrl: assetRoot + 'standard_fonts/',
        wasmUrl: assetRoot + 'wasm/',
      })
      const pdf = await loading.promise
      if (closed) return
      previous.onclick = () => { pageNumber -= 1; paint(pdf) }
      next.onclick = () => { pageNumber += 1; paint(pdf) }
      await paint(pdf)
    } catch (error) {
      unavailable(error)
    }
  }

  open()
  return () => {
    closed = true
    painting?.cancel()
    loading?.destroy().catch(() => {})
  }
}
