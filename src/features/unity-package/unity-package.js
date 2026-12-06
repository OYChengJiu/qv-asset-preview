const abortError = signal => signal?.reason ?? new DOMException('已取消读取 Unity 包。', 'AbortError')

/** Scan a local File/Blob or an authenticated download's response.body. */
export function inspectUnityPackage(fileOrStream, signal) {
  if (signal?.aborted) return Promise.reject(abortError(signal))
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./unity-package.worker.js', import.meta.url), { type: 'module' })
    let sourceReader
    let done = false
    const finish = (callback, value) => {
      if (done) return
      done = true
      signal?.removeEventListener('abort', abort)
      worker.terminate()
      if (sourceReader) {
        void sourceReader.cancel().catch(() => {})
        sourceReader.releaseLock()
      }
      callback(value)
    }
    const abort = () => finish(reject, abortError(signal))
    signal?.addEventListener('abort', abort, { once: true })
    worker.onerror = event => finish(reject, new Error(event.message || '无法启动 Unity 包读取器。'))
    worker.onmessageerror = () => finish(reject, new Error('浏览器无法传递 Unity 包数据。'))
    worker.onmessage = async ({ data }) => {
      if (data.type === 'pull' && sourceReader) {
        try {
          const part = await sourceReader.read()
          if (done) return
          if (part.done) worker.postMessage({ type: 'end' })
          else {
            // A caller can own the backing buffer or supply a partial view.
            // Copy only this requested chunk to avoid detaching their storage.
            const bytes = new Uint8Array(part.value)
            worker.postMessage({ type: 'chunk', bytes }, [bytes.buffer])
          }
        } catch (error) {
          if (!done) finish(reject, new Error('读取 Unity 包的数据流失败。', { cause: error }))
        }
      } else if (data.type === 'result') finish(resolve, data.result)
      else if (data.type === 'error') finish(reject, new Error(data.message))
    }
    try {
      if (fileOrStream instanceof Blob) {
        worker.postMessage({ type: 'scan', source: fileOrStream })
      } else if (typeof fileOrStream?.getReader === 'function' && !fileOrStream.locked) {
        // Keep a cancellation handle on the original response even when its
        // transferable proxy is already running in a terminated worker.
        sourceReader = fileOrStream.getReader()
        const transferable = new ReadableStream({
          async pull(controller) {
            try {
              const part = await sourceReader.read()
              if (part.done) controller.close()
              else controller.enqueue(part.value)
            } catch (error) {
              controller.error(error)
            }
          },
        }, { highWaterMark: 0 })
        try {
          worker.postMessage({ type: 'scan', source: transferable }, [transferable])
        } catch (error) {
          if (error.name !== 'DataCloneError' && error.name !== 'TypeError') throw error
          worker.postMessage({ type: 'stream' })
        }
      } else {
        throw new Error('请选择 Unity 包或提供可读取的文件流。')
      }
    } catch (error) {
      finish(reject, error)
    }
  })
}
