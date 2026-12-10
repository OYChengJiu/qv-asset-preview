// 读取一次工作线程结果，并在成功、失败或切换素材时回收线程。
export async function workerResult(worker, input, signal) {
  const cleanup = new AbortController();
  try {
    signal.throwIfAborted();
    return await new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true, signal: cleanup.signal });
      worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data);
      worker.onerror = event => reject(new Error(event.message || '无法启动离线预览解码器。'));
      worker.postMessage(input);
    });
  } finally {
    cleanup.abort();
    worker.terminate();
  }
}
