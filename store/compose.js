// Kadry promocyjne 1280×800, kafelek 440×280 i film 1920×1080 z ujęć store/raw.
// Uruchomienie: node store/capture.js && node store/compose.js [--video]
const { chromium } = require('@playwright/test');
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const RAW = path.join(__dirname, 'raw'), OUT = path.join(__dirname, 'assets');
const uri = (f, type = 'image/png') => `data:${type};base64,${fs.readFileSync(f).toString('base64')}`;
const img = (n) => uri(path.join(RAW, n + '.png'));
const icon = uri(path.join(__dirname, '../icons/icon128.png'));

// [ujęcie, nadtytuł, hasło, opis, wyróżniki]
const SLIDES = {
  en: [
    ['detect', 'NO CODE NEEDED', 'Turn any list into data', 'IonScrape finds repeating items on the page for you.', ['One-click list detection', 'Or point and click yourself']],
    ['columns', 'SMART SUGGESTIONS', 'Columns, ready to go', 'Title, price, link and image are proposed automatically.', ['Preview before you add', 'Rename anything']],
    ['results', 'EXPORT ANYWHERE', 'Spreadsheet in seconds', 'Run it and take your data where you need it.', ['CSV · JSON · XLSX · Markdown', 'Copy straight to a sheet']],
    ['emails', 'QUICK EXTRACT', 'Emails, links, tables. One click.', 'No setup: grab what you need from the current page.', ['Phones and images too', 'Deduplicated results']],
    ['tab2', 'PRIVATE BY DESIGN', 'Your data stays yours', 'No account, no cloud, no tracking. It runs in your browser.', ['Per-site permission', 'Page to Markdown or screenshot']],
  ],
  pl: [
    ['detect', 'BEZ KODOWANIA', 'Zamień listę na dane', 'IonScrape sam znajduje powtarzające się elementy na stronie.', ['Wykrywanie listy jednym kliknięciem', 'Albo wskaż je sam']],
    ['columns', 'INTELIGENTNE PROPOZYCJE', 'Kolumny gotowe od razu', 'Tytuł, cena, link i obraz proponują się same.', ['Podgląd przed dodaniem', 'Dowolne nazwy kolumn']],
    ['results', 'EKSPORT DOKĄD CHCESZ', 'Arkusz w kilka sekund', 'Uruchom i zabierz dane tam, gdzie ich potrzebujesz.', ['CSV · JSON · XLSX · Markdown', 'Kopiuj prosto do arkusza']],
    ['emails', 'SZYBKIE WYCIĄGANIE', 'E-maile, linki, tabele. Jeden klik.', 'Bez konfiguracji: bierzesz z bieżącej strony to, czego szukasz.', ['Także telefony i obrazy', 'Wyniki bez duplikatów']],
    ['tab2', 'PRYWATNOŚĆ', 'Twoje dane zostają u Ciebie', 'Bez konta, chmury i śledzenia. Działa w Twojej przeglądarce.', ['Zgoda osobno dla każdej strony', 'Strona jako Markdown lub zrzut']],
  ],
};
const CSS = `*{box-sizing:border-box;margin:0;padding:0}body{width:1280px;height:800px;overflow:hidden;font-family:'Noto Sans',system-ui;color:#fff;
background:radial-gradient(1000px 700px at 85% 10%,#23a27b,transparent),linear-gradient(135deg,#0a3f31,#12705a)}
.brand{position:absolute;left:72px;top:56px;display:flex;gap:14px;align-items:center;font-size:28px;font-weight:700}.brand img{width:48px;height:48px;border:2px solid #fff5;border-radius:12px}
.copy{position:absolute;left:72px;top:176px;width:570px}.kick{color:#a8f0d6;font-size:18px;font-weight:700;letter-spacing:3px}
h1{font-size:60px;line-height:1.1;margin:16px 0 22px;letter-spacing:-1px}p{font-size:24px;line-height:1.45;color:#dcf3ea}
ul{list-style:none;margin-top:34px}li{font-size:21px;font-weight:600;margin:14px 0;display:flex;gap:12px}li:before{content:'✓';color:#5ff0bb}
.frame{position:absolute;left:720px;top:48px;width:488px;height:790px;border-radius:20px 20px 0 0;overflow:hidden;background:#fff;box-shadow:0 30px 80px #0008}
.bar{height:34px;background:#e9edf0;display:flex;gap:7px;align-items:center;padding-left:16px}.bar i{width:11px;height:11px;border-radius:50%;background:#b9c2c9}
.frame img{width:100%;display:block}`;
const slide = (lang, [shot, kick, title, desc, list]) => `<!doctype html><meta charset="utf-8"><style>${CSS}</style>
<div class="brand"><img src="${icon}">IonScrape</div><div class="copy"><div class="kick">${kick}</div><h1>${title}</h1><p>${desc}</p><ul>${list.map((x) => `<li>${x}</li>`).join('')}</ul></div>
<div class="frame"><div class="bar"><i></i><i></i><i></i></div><img src="${img(`${lang}-${shot}-panel`)}"></div>`;
const tile = () => `<!doctype html><meta charset="utf-8"><style>${CSS}body{width:440px;height:280px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;text-align:center}
img{width:72px;height:72px;border:2px solid #fff5;border-radius:18px}b{font-size:38px}span{font-size:18px;color:#cdeee2}</style><img src="${icon}"><b>IonScrape</b><span>Point. Click. Export data.</span>`;

const marquee = () => `<!doctype html><meta charset="utf-8"><style>${CSS}body{width:1400px;height:560px}.copy{top:150px;left:80px;width:760px}.brand{left:80px;top:52px}h1{font-size:64px}.frame{left:880px;top:40px;width:440px;height:560px}</style>
<div class="brand"><img src="${icon}">IonScrape</div><div class="copy"><h1>Scrape data<br>without code</h1><p>Lists, emails and tables to CSV, Excel or JSON.</p><ul><li>Runs locally, no account</li></ul></div>
<div class="frame"><div class="bar"><i></i><i></i><i></i></div><img src="${img('en-results-panel')}"></div>`;

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ channel: 'chromium' });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  for (const [lang, list] of Object.entries(SLIDES)) {
    for (const [i, s] of list.entries()) {
      await page.setContent(slide(lang, s), { waitUntil: 'load' });
      await page.screenshot({ path: path.join(OUT, `${lang}-${i + 1}-${s[0]}.png`) }); // 24-bit, bez alfy
    }
  }
  await page.setViewportSize({ width: 440, height: 280 });
  await page.setContent(tile());
  await page.screenshot({ path: path.join(OUT, 'promo-tile-440x280.png') });
  await page.screenshot({ path: path.join(OUT, 'promo-tile-440x280.jpg'), type: 'jpeg', quality: 92 });
  await page.setViewportSize({ width: 1400, height: 560 });
  await page.setContent(marquee(), { waitUntil: 'load' });
  await page.screenshot({ path: path.join(OUT, 'promo-marquee-1400x560.png') });
  await page.screenshot({ path: path.join(OUT, 'promo-marquee-1400x560.jpg'), type: 'jpeg', quality: 92 });
  if (process.argv.includes('--video')) await video(browser);
  await browser.close();
})();

// Film EN: slajdy 1280×800 w kadrze 16:9 (skala 1.35) z animacją liczoną klatka po klatce.
async function video(browser) {
  const FPS = 30, DUR = 5, END = 4;
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  const ff = spawn('ffmpeg', ['-y', '-v', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-i', '-', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-movflags', '+faststart', path.join(OUT, 'ionscrape-promo-en.mp4')], { stdio: ['pipe', 'inherit', 'inherit'] });
  const done = new Promise((ok, no) => ff.on('close', (c) => (c ? no(new Error('ffmpeg ' + c)) : ok())));
  const write = (b) => new Promise((r) => (ff.stdin.write(b) ? r() : ff.stdin.once('drain', r)));
  const wrap = (body) => `<!doctype html><meta charset="utf-8"><style>${CSS}body{width:1920px;height:1080px}
  .stage{position:absolute;left:96px;top:0;width:1280px;height:800px;transform:scale(1.35);transform-origin:0 0}
  .end{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:36px}.end img{width:180px}.end b{font-size:90px}.end span{font-size:42px;color:#cdeee2}</style>${body}`;
  const scene = async (html, seconds, frame) => {
    await page.setContent(wrap(html), { waitUntil: 'load' });
    for (let f = 0; f < seconds * FPS; f++) {
      await page.evaluate(frame, [f / FPS, seconds]);
      await write(await page.screenshot({ type: 'jpeg', quality: 95 }));
    }
  };
  const end = (title, sub) => `<div class="end"><img src="${icon}"><b>${title}</b><span>${sub}</span></div>`;
  const fadeEnd = ([t, d]) => { document.querySelector('.end').style.opacity = Math.min(1, t * 2, (d - t) * 3); };
  await scene(end('IonScrape', 'Point. Click. Export data.'), 3, fadeEnd);
  for (const s of SLIDES.en) {
    const body = slide('en', s).replace(/^[\s\S]*?<\/style>/, '');
    await scene(`<div class="stage">${body}</div>`, DUR, ([t, d]) => {
      const ease = (x) => 1 - Math.pow(1 - Math.max(0, Math.min(1, x)), 3);
      document.querySelector('.stage').style.opacity = Math.min(1, t * 3, (d - t) * 3);
      document.querySelectorAll('.kick,h1,p,li').forEach((e, i) => { const k = ease((t - 0.15 - i * 0.18) * 1.6); e.style.opacity = k; e.style.transform = `translateY(${(1 - k) * 24}px)`; });
      document.querySelector('.frame').style.transform = `translateY(${(1 - ease(t * 1.2)) * 140}px) scale(${1 + 0.025 * (t / d)})`;
    });
  }
  await scene(end('IonScrape', 'Free on the Chrome Web Store'), END, fadeEnd);
  ff.stdin.end();
  await done;
}
