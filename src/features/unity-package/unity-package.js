const abortError = signal => signal?.reason ?? new DOMException('已取消读取 Unity 包。', 'AbortError')

/* 扫描本地文件、Blob 或已授权下载的响应流。 */
export function inspectUnityPackage(fileOrStream, signal, options = {}) {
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
            // 调用方可能持有底层缓冲区，或者只传入它的一部分。
            // 只复制工作线程本次请求的数据块，避免转移调用方的存储。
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
        worker.postMessage({ type: 'scan', source: fileOrStream, options })
      } else if (typeof fileOrStream?.getReader === 'function' && !fileOrStream.locked) {
        // 保留取消原始响应的入口，
        // 即使已转移的代理所在工作线程已经终止。
        sourceReader = fileOrStream.getReader()
        const transferable = new ReadableStream({
          // 向工作线程补送下一块归档数据。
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
          worker.postMessage({ type: 'scan', source: transferable, options }, [transferable])
        } catch (error) {
          if (error.name !== 'DataCloneError' && error.name !== 'TypeError') throw error
          worker.postMessage({ type: 'stream', options })
        }
      } else {
        throw new Error('请选择 Unity 包或提供可读取的文件流。')
      }
    } catch (error) {
      finish(reject, error)
    }
  })
}
