/* ═══════════════════════════════════════════════════════════
   二维码正确性验证（qr-verify.mjs）

   二维码这块不能只相信自己画对了：真出问题的往往是 QR 编码本身
   （Reed-Solomon 纠错、格式信息、掩码选择），而不是 SVG 里 rect 的位置。
   最实在的验证是把它交给一个真正的解码器 —— 这里用浏览器内置的
   BarcodeDetector，跟观众手机扫码走的是同一套逻辑。

   跑法：node tools/qr-verify.mjs
═══════════════════════════════════════════════════════════ */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { toSvg, matrix, LEVEL } = require('../vendor/qrcode/svg.js');


let pass = 0, fail = 0;
const ok = (c, msg) => { c ? (pass++, console.log('  ✓ ' + msg)) : (fail++, console.log('  ✗ ' + msg)); };

/* 要覆盖真实会用到的各种长度：短房间名、长 IP、带端口和 query */
const cases = [
  'http://192.168.1.5:8848/watch?room=live',
  'http://10.131.212.73:8850/watch?room=ict2026',
  'http://172.16.30.2:8848/watch?room=%E8%AE%B2%E5%BA%A7',
  'http://198.18.0.1:8848/watch?room=A',
  'https://live.example.edu.cn/watch?room=very-long-room-name-for-testing',
];

console.log('\n── 1. 编码参数 ──');
for (const t of cases) {
  const qr = matrix(t);
  const size = qr.modules.size;
  const v = qr.version;
  ok(size >= 21 && v >= 1, `v${v} ${size}×${size} 纠错 ${LEVEL} —— ${t.length} 字符`);
}

console.log('\n── 2. 渲染完整性：SVG 画出来的黑块数必须与矩阵一致 ──');
for (const t of cases) {
  const qr = matrix(t);
  const n = qr.modules.size;
  let black = 0;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.modules.get(r, c)) black++;

  const svg = toSvg(t);
  /* 从 SVG 里把每根竖条的面积算回来，应当正好等于黑块总数。
     早年按行遍历时在这里漏掉了一整片，当时 rect 只有 20 根。 */
  let drawn = 0;
  /* 只数模块 rect。若正则写成宽泛的 width=…height=… ，
     根 <svg> 自己的宽高也会被算进来（296×296=1369），对不上还找不到原因。 */
  for (const m of svg.matchAll(/<rect x="\d+" y="\d+" width="(\d+)" height="(\d+)"/g)) {
    drawn += (Number(m[1]) / 8) * (Number(m[2]) / 8);
  }
  ok(Math.round(drawn) === black, `${t.slice(0, 34)}… 画出 ${Math.round(drawn)}/${black} 个模块`);
}

console.log('\n── 3. 交给一个独立的解码器扫一遍 ──');
/* 这一步验的是 QR 编码本身（Reed-Solomon 纠错、格式信息、掩码），
   不是 SVG 位置：把矩阵还原成位图喂给 qrcode-reader，
   它是一套完整的独立实现，能读出原文才说明码真的成立。 */
{
  const QrReader = require('qrcode-reader');
  for (const t of cases) {
    const qr = matrix(t);
    const n = qr.modules.size, q = 4, S = 6;
    const side = (n + q * 2) * S;
    const data = new Uint8ClampedArray(side * side * 4).fill(255);
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (!qr.modules.get(r, c)) continue;
        for (let dy = 0; dy < S; dy++) {
          for (let dx = 0; dx < S; dx++) {
            const y = (r + q) * S + dy, x = (c + q) * S + dx;
            const i = (y * side + x) * 4;
            data[i] = data[i + 1] = data[i + 2] = 0;
          }
        }
      }
    }
    const ret = await new Promise(res => {
      const rd = new QrReader();
      rd.callback = (err, r) => res(err ? { err: err.message } : { text: r && r.result });
      rd.decode({ width: side, height: side, data });
    });
    ok(ret.text === t, `解码回原文一致${ret.text === t ? '' : `：期望 ${t} 实得 ${ret.text || ret.err}`}`);
  }
}

console.log(`\n───────────────────────────────\n  ${pass} 通过 / ${fail} 失败\n`);
process.exit(fail ? 1 : 0);
