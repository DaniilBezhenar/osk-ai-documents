const db = new Promise((resolve, reject) => {
  const request = indexedDB.open('osk-ai-documents-public-demo-v1', 1)
  request.onupgradeneeded = () => request.result.createObjectStore('documents', { keyPath: 'id' })
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error)
})

async function transaction(mode, action) {
  const database = await db
  return new Promise((resolve, reject) => {
    const tx = database.transaction('documents', mode)
    const request = action(tx.objectStore('documents'))
    tx.oncomplete = () => resolve(request.result)
    tx.onabort = () => reject(tx.error ?? request.error)
  })
}

export const listRecords = () => transaction('readonly', store => store.getAll())
export const putRecord = record => transaction('readwrite', store => store.put(record))
export const deleteRecord = id => transaction('readwrite', store => store.delete(id))
