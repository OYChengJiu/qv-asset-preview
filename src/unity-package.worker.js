import { scanUnityPackage } from './unity-package-reader.js'

let streamController
let acknowledge

self.onmessage = async ({ data }) => {
  if (data.type === 'chunk' || data.type === 'end') {
    if (data.type === 'end') streamController.close()
    else streamController.enqueue(data.bytes)
    acknowledge()
    return
  }
  try {
    let source = data.source
    if (data.type === 'stream') {
      // Backpressure also applies on browsers without transferable streams.
      source = new ReadableStream({
        start(controller) { streamController = controller },
        pull() {
          return new Promise(resolve => {
            acknowledge = resolve
            self.postMessage({ type: 'pull' })
          })
        },
      })
    }
    const result = await scanUnityPackage(source)
    self.postMessage({ type: 'result', result })
  } catch (error) {
    self.postMessage({ type: 'error', message: error.message || '无法读取 Unity 包。' })
  }
}
