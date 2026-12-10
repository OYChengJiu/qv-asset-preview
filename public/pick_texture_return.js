// 原预览窗口会先核验弹出窗口、同源地址和一次性状态，再使用回传路径。
if (window.opener && !window.opener.closed) {
  const params = new URLSearchParams(location.search);
  const result = new URLSearchParams();
  for (const key of ['status', 'error', 'state', 'appName', 'method', 'path']) {
    if (params.has(key)) result.set(key, params.get(key));
  }
  window.opener.postMessage({type: 'prismstudio:texture-result', query: result.toString()}, location.origin);
} else {
  document.getElementById('result').textContent = '浏览器未保留原预览窗口连接。请关闭此页，回到模型预览重试，也可选择本机图片。';
}
