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
      // 即使浏览器无法转移数据流，仍按工作线程的处理速度供给数据。
      source = new ReadableStream({
        // 初始化工作线程的扫描任务。
        start(controller) { streamController = controller },
        // 按处理进度向主线程请求下一块数据。
        pull() {
          return new Promise(resolve => {
            acknowledge = resolve
            self.postMessage({ type: 'pull' })
          })
        },
      })
    }
    const result = await scanUnityPackage(source, data.options)
    // 提取时只把本次选中的条目传回主线程，避免复制整包索引。
    if (result.files && data.options?.includeGuids)
      result.entries = result.entries.filter(entry => result.files.has(entry.guid))
    self.postMessage({ type: 'result', result })
  } catch (error) {
    self.postMessage({ type: 'error', message: error.message || '无法读取 Unity 包。' })
  }
}
