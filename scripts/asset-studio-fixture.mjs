import sharp from 'sharp';

/** One drawing with everything that is easy to lose when a part is taken out: CSS, nested transforms, linked gradients, clip, mask, image and nested use. */
export async function createAssetFixture() {
  const picture = (await sharp({ create: { width: 40, height: 40, channels: 3, background: '#d9822b' } }).png().toBuffer()).toString('base64');
  return `<?xml version="1.0"?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 400 240" width="400" height="240" onload="alert(1)">
<style>.bar{fill:url(#shade)} .title{font:700 20px sans-serif;fill:#7a1f1f} g.chart text{font:11px sans-serif;fill:#444} #badge{transform:rotate(10deg);transform-box:fill-box;transform-origin:center}</style>
<defs><linearGradient id="base"><stop offset="0" stop-color="#1f6f66"/><stop offset="1" stop-color="#9fd8c8"/></linearGradient><linearGradient id="shade" xlink:href="#base" x1="0" y1="0" x2="0" y2="1"/>
<clipPath id="round"><circle cx="20" cy="20" r="18"/></clipPath><mask id="hole"><rect width="40" height="40" fill="white"/><circle cx="20" cy="20" r="8" fill="black"/></mask>
<g id="dot"><circle r="5"/></g><g id="pair"><use href="#dot"/><use href="#dot" x="14"/></g></defs>
<text class="title" x="20" y="30">Sales <tspan font-style="italic">2026</tspan></text>
<g class="chart" id="chart" transform="translate(20 60) scale(1.1)"><g id="bars" transform="translate(10 0)"><rect class="bar" y="60" width="30" height="60"/><rect class="bar" x="45" y="30" width="30" height="90"/><rect class="bar" x="90" width="30" height="120"/></g><text x="12" y="135">Q1</text><text x="57" y="135">Q2</text><text x="102" y="135">Q3</text></g>
<g id="logo" transform="translate(250 40)"><image clip-path="url(#round)" width="40" height="40" href="data:image/png;base64,${picture}"/><rect width="40" height="40" fill="#335577" mask="url(#hole)" transform="translate(50 0)"/><use href="#pair" x="105" y="20" fill="#cc3333"/></g>
<rect id="badge" x="260" y="160" width="80" height="40" rx="6" fill="#cc3333"/>
<script>alert(1)</script></svg>`;
}
