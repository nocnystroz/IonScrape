// Miniatura YouTube 1280×720: node store/youtube/thumb.js (wymaga ujęć z store/capture.js).
const { chromium } = require('@playwright/test');
const fs = require('fs'), path = require('path');
const uri = (f) => `data:image/png;base64,${fs.readFileSync(path.join(__dirname, f)).toString('base64')}`;
(async () => {
  const b = await chromium.launch({ channel: 'chromium' });
  const p = await b.newPage({ viewport: { width: 1280, height: 720 } });
  await p.setContent(`<meta charset="utf-8"><style>body{margin:0;width:1280px;height:720px;overflow:hidden;font-family:'Noto Sans';color:#fff;background:linear-gradient(135deg,#0a3f31,#1b8f6c)}
  .t{position:absolute;left:64px;top:70px;width:680px}.b{display:flex;gap:18px;align-items:center;font-size:40px;font-weight:700}.b img{width:72px;height:72px;border:3px solid #fff6;border-radius:16px}
  h1{font-size:104px;line-height:1.02;margin:44px 0 40px}h1 em{color:#5ff0bb;font-style:normal}span{background:#fff;color:#0a3f31;font-size:36px;font-weight:700;padding:14px 26px;border-radius:12px}
  .f{position:absolute;left:770px;top:60px;width:460px;border-radius:20px;overflow:hidden;box-shadow:0 30px 80px #0009;transform:rotate(3deg)}.f img{width:100%;display:block}</style>
  <div class="t"><div class="b"><img src="${uri('../../icons/icon128.png')}">IonScrape</div><h1>Scrape data<br><em>without code</em></h1><span>Free Chrome extension</span></div>
  <div class="f"><img src="${uri('../raw/en-results-panel.png')}"></div>`);
  await p.screenshot({ path: path.join(__dirname, 'thumbnail.png') });
  await b.close();
})();
