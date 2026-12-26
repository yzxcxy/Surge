import { Resvg } from '@resvg/resvg-js';
import { writeFileSync } from 'node:fs';

// The folded sheet and sun share a single drawing across PWA and Android.
// Keep the foreground inside the adaptive icon's safe circle. Android masks
// the edge of the background, so never pre-round its corners.
const mark = `
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2=".75" y2="1">
      <stop stop-color="#3C567B"/><stop offset="1" stop-color="#192942"/>
    </linearGradient>
    <linearGradient id="paper" x1=".2" y1="0" x2=".8" y2="1">
      <stop stop-color="#FFFFFF"/><stop offset="1" stop-color="#DAEBFF"/>
    </linearGradient>
    <linearGradient id="sun" x1=".15" y1=".1" x2=".6" y2="1">
      <stop stop-color="#FFE29F"/><stop offset="1" stop-color="#FFB83B"/>
    </linearGradient>
  </defs>
  <g transform="rotate(-8 54 54)">
    <path d="M23 30Q23 19 34 19H74Q85 19 85 30V60Q71 50 55 57L23 70Z" fill="url(#paper)"/>
    <circle cx="65" cy="39" r="11" fill="url(#sun)"/>
    <path d="M23 50C38 39 54 56 69 50Q77 47 85 42V60Q71 50 55 57L23 70Z" fill="#ABC8F0"/>
    <path d="M23 64C38 48 55 67 85 47V58Q85 66 79 72L66 84Q61 89 53 89H34Q23 89 23 78Z" fill="#233B59"/>
    <path d="M23 72C41 55 59 74 85 53V58Q85 66 79 72L66 84Q61 89 53 89H34Q23 89 23 78Z" fill="url(#paper)"/>
    <path d="M59 88Q63 85 63 79V76Q63 68 71 68H75Q80 68 83 65Q82 69 79 72L66 84Q63 87 59 88Z" fill="#FFCC65"/>
  </g>`;
const render = (size, adaptive = false, round = false) => {
  const backdrop = adaptive ? '' : `<rect width="108" height="108" rx="${round ? 54 : 0}" fill="url(#sky)"/>`;
  const transform = adaptive ? 'translate(15.12 15.12) scale(.72)' : '';
  const source = `<svg xmlns="http://www.w3.org/2000/svg" width="108" height="108" viewBox="0 0 108 108">${backdrop}<g transform="${transform}">${mark}</g></svg>`;
  return new Resvg(source, { fitTo: { mode: 'width', value: size } }).render().asPng();
};

for (const size of [192, 512]) {
  writeFileSync(new URL(`../web/icon-${size}.png`, import.meta.url), render(size));
}

const densities = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 };
for (const [density, size] of Object.entries(densities)) {
  const dir = new URL(`../android/app/src/main/res/mipmap-${density}/`, import.meta.url);
  const icon = render(size);
  writeFileSync(new URL('ic_launcher.png', dir), icon);
  writeFileSync(new URL('ic_launcher_round.png', dir), render(size, false, true));
  writeFileSync(new URL('ic_launcher_foreground.png', dir), render(size * 108 / 48, true));
}
