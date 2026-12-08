// 水印工坊 · 本地静态服务
// 作用：用 http://127.0.0.1 打开页面，浏览器才肯给「选文件夹保存」和 PDF 渲染的权限
const http = require('http');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');

const ROOT = __dirname;
const START_PORT = 8899;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.pdf': 'application/pdf'
};

const server = http.createServer((req, res) => {
  let urlPath;
  try {
    urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  } catch (e) {
    res.writeHead(400); res.end('bad request'); return;
  }
  if (urlPath === '/' || urlPath === '') urlPath = '/index.html';

  const rel = path.normalize(urlPath).replace(/^[\\/]+/, '');
  const filePath = path.join(ROOT, rel);

  // 只允许读本目录内的文件
  if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) {
    res.writeHead(403); res.end('forbidden'); return;
  }

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not found: ' + rel);
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      // 不缓存，改完代码刷新就生效，省得跟缓存打架
      'Cache-Control': 'no-store, no-cache, must-revalidate'
    });
    res.end(data);
  });
});

let port = START_PORT;

function listen(p) {
  server.listen(p, '127.0.0.1', () => {
    const url = 'http://127.0.0.1:' + p + '/';
    console.log('');
    console.log('  水印工坊已启动');
    console.log('  地址：' + url);
    console.log('');
    console.log('  浏览器已经自动打开。用完关掉这个黑窗口就停了。');
    console.log('');
    if (!process.env.WM_NO_OPEN) {
      if (process.platform === 'win32') exec('start "" "' + url + '"');
      else if (process.platform === 'darwin') exec('open "' + url + '"');
      else exec('xdg-open "' + url + '"');
    }
  });
}

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE' && port < START_PORT + 10) {
    port++;
    setTimeout(() => listen(port), 120);
    return;
  }
  console.log('');
  console.log('  启动失败：' + e.message);
  console.log('  可以先关掉之前打开的黑窗口再试一次。');
  process.exit(1);
});

listen(port);
