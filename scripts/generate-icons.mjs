import { Resvg } from '@resvg/resvg-js';
import { readFileSync, writeFileSync } from 'node:fs';

// Ordinary icons include the black backdrop; Android supplies it as a separate
// adaptive background layer so launcher animations use the same opaque color.
const image = readFileSync(new URL('../web/icon-source.png', import.meta.url)).toString('base64');
const render = (size, adaptive = false) => {
  const inset = adaptive ? 15 : 0;
  const edge = 108 - inset * 2;
  const backdrop = adaptive ? '' : '<rect width="108" height="108" fill="#000000"/>';
  const source = `<svg xmlns="http://www.w3.org/2000/svg" width="108" height="108" viewBox="0 0 108 108">${backdrop}<image x="${inset}" y="${inset}" width="${edge}" height="${edge}" href="data:image/png;base64,${image}"/></svg>`;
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
  writeFileSync(new URL('ic_launcher_round.png', dir), icon);
  writeFileSync(new URL('ic_launcher_foreground.png', dir), render(size * 108 / 48, true));
}
