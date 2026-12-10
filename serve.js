/* 静态服务：常驻独立进程
 * 之前服务是随某个前台命令起的，命令退出时端口一起没了，
 * 后面 verify / shots / probe 全撞 ERR_CONNECTION_REFUSED。
 * 拆成独立进程 + run_in_background 起，就不会再被连带。
 */
const { createServer } = require('http');
const { readFileSync } = require('fs');
const { extname } = require('path');
const webFile = require('./web-file');

const ROOT = __dirname;
const PORT = 8848;
const MIME = {
  '.html':'text/html; charset=utf-8',
  '.js'  :'text/javascript; charset=utf-8',
  '.css' :'text/css; charset=utf-8',
  '.json':'application/json; charset=utf-8',
  '.png' :'image/png',
  '.jpg' :'image/jpeg',
  '.jpeg':'image/jpeg',
  '.webp':'image/webp',
  '.svg' :'image/svg+xml',
  '.woff2':'font/woff2',
};

createServer((req, res) => {
  const p = req.url.split('?')[0];
  const f = webFile(p);
  if(!f){
    res.writeHead(404, {'Content-Type':'text/plain; charset=utf-8'});
    return res.end('404 ' + p);
  }
  res.writeHead(200, {
    'Content-Type': MIME[extname(f).toLowerCase()] || 'application/octet-stream',
    'Cache-Control': 'no-store',
  });
  res.end(readFileSync(f));
}).listen(PORT, '127.0.0.1', () => {
  console.log('serving ' + ROOT + ' on http://127.0.0.1:' + PORT + '/src/index.html');
});
