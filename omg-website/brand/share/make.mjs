// Makes the link-preview images from share.html: public/og.jpg (home, and the
// pages without their own) and public/img/share/<page>.jpg.
//
//   node brand/share/make.mjs        (needs Playwright: npx playwright install chromium)
//
// Remake them when the logo changes, or when one of the photos they use
// (glam-1, glam-3, glam-5) is taken off the site.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = (path) => fileURLToPath(new URL(path, import.meta.url));
// Playwright may be installed globally rather than in this project: require() finds it either way.
const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = { home: '../../public/og.jpg', makeup: '../../public/img/share/makeup.jpg', hair: '../../public/img/share/hair.jpg', bridal: '../../public/img/share/bridal.jpg', gallery: '../../public/img/share/gallery.jpg' };

mkdirSync(here('../../public/img/share'), { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
for (const [name, file] of Object.entries(OUT)) {
  const url = pathToFileURL(here('./share.html'));
  url.search = `?page=${name}`;
  await page.goto(url.href);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.images].map((img) => img.decode().catch(() => {})));
  });
  await page.screenshot({ path: here(file), type: 'jpeg', quality: 84 });
  console.log(`${name} -> ${file}`);
}
await browser.close();
