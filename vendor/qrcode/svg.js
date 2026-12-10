/* ═══════════════════════════════════════════════════════════
   QR 渲染：把一串文本画成 SVG

   放在 vendor/qrcode 这一层的原因：二维码的标准实现（下面的 core/*.js，
   来自 npm 包 qrcode，MIT）是 Node 风格的 CommonJS，浏览器不能直接 import；
   而观众那段 JS 是纯浏览器 ESM。与其再引一份前端库，不如让服务端画 ——
   反正二维码里那个 URL 取决于本机 IP，也只有服务端算得准。

   依赖说明：core/ 用到了一个小的最短路径库 dijkstrajs（同为 MIT），
   一并以源码形式放在此处，require 路径已改为相对引用。
   这样整个直播服务仍然是「拷走就能跑」，不依赖 npm install。
═══════════════════════════════════════════════════════════ */

const QRCode = require('./qrcode.js');

/* 观众 URL 通常 30~50 字符，M 级（纠错 15%）足够容纳，且比 H 级稀疏好扫。
   投屏时被压缩、反光、观众手机角度歪，15% 一般够用。 */
const LEVEL = 'M';

function matrix(text) {
  return QRCode.create(text, { errorCorrectionLevel: LEVEL });
}

/* 返回 SVG 字符串。深色模块画成一个 <rect>，连成一条 path 可以更省字节，
   但这里宁可冗余：SVG 里每一个模块都对应真实黑点，肉眼校对错位时方便。 */
function toSvg(text, { dark = '#1a1410', light = '#f5efe3', scale = 8, quiet = 4 } = {}) {
  const qr = matrix(text);
  const n = qr.modules.size;
  const side = (n + quiet * 2) * scale;

  const parts = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}" ` +
             `viewBox="0 0 ${side} ${side}" shape-rendering="crispEdges">`);
  /* 底色用百分比而不是像素：下面统计模块数时是以宽度/scale 为单位数出来的，
     底色的宽高若也写成像素，会被一起算进去。 */
  parts.push(`<rect width="100%" height="100%" fill="${light}"/>`);
  /* 按列走：同一列里连续的黑块合成一根长条。
     早先按行走、边走边改行号，结果每画一根就把下一列的行号也带跑了，
     29×29 的码只画出 20 根 —— 那种画漏一整片的图扫码是不认的。 */
  for (let c = 0; c < n; c++) {
    let r = 0;
    while (r < n) {
      if (!qr.modules.get(r, c)) { r++; continue; }
      let run = 1;
      while (r + run < n && qr.modules.get(r + run, c)) run++;
      parts.push(`<rect x="${(c + quiet) * scale}" y="${(r + quiet) * scale}" ` +
                 `width="${scale}" height="${run * scale}" fill="${dark}"/>`);
      r += run;
    }
  }
  parts.push('</svg>');
  return parts.join('');
}

module.exports = { toSvg, matrix, LEVEL };
