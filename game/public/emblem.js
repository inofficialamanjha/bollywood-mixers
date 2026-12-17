let instance = 0;

export function createEmblem(label = 'studio') {
  const id = `kbc-${label.replace(/[^a-z0-9-]/gi, '')}-${++instance}`;
  const point = (angle, radius = 199) => {
    const radians = (angle - 90) * Math.PI / 180;
    return `${(320 + Math.cos(radians) * radius).toFixed(2)} ${(320 + Math.sin(radians) * radius).toFixed(2)}`;
  };
  const strings = Array.from({ length: 48 }, (_, index) =>
    `M ${point(index * 7.5)} L ${point(index * 7.5 + 142.5)}`
  ).join(' ');
  const ticks = Array.from({ length: 72 }, (_, index) =>
    `<path d="M 320 101 v ${index % 6 === 0 ? 9 : 4}" transform="rotate(${index * 5} 320 320)"/>`
  ).join('');
  const notes = Array.from({ length: 6 }, (_, index) =>
    `<g transform="rotate(${index * 60} 320 320) translate(320 171) scale(1.13)">
      <path d="M-12 14V-20L19-28V8h-6v-24L-6-11v30c0 8-7 13-15 12-8-1-9-9-3-13 3-2 8-3 12-2v-2ZM13 7c-5-2-12 0-15 4-5 7 0 13 7 12 8-1 14-7 14-14V3h-6v4Z"/>
      <path d="m-8-16 23-6" fill="none" stroke="#fff3b0" stroke-width="1.5"/>
    </g>`
  ).join('');
  const diamonds = [60, 120, 240, 300].map(angle =>
    `<path d="M 0 -9 7 0 0 9 -7 0 Z" transform="translate(${point(angle, 247)})"/>`
  ).join('');

  return `<svg class="emblem-svg" viewBox="0 0 640 640" role="img"
    aria-labelledby="${id}-label" xmlns="http://www.w3.org/2000/svg">
    <title id="${id}-label">Kaun Banega Crorepati — Bollywood Edition</title>
    <defs>
      <linearGradient id="${id}-gold" x1="0" y1="0" x2=".7" y2="1">
        <stop stop-color="#fff3b0"/><stop offset=".26" stop-color="#f2c14e"/>
        <stop offset=".55" stop-color="#b8860b"/><stop offset=".75" stop-color="#ffe89a"/>
        <stop offset="1" stop-color="#7a5410"/>
      </linearGradient>
      <linearGradient id="${id}-silver" x1="0" y1="0" x2="0" y2="1">
        <stop stop-color="#ffffff"/><stop offset=".28" stop-color="#e9effb"/>
        <stop offset=".48" stop-color="#8a93a8"/><stop offset=".5" stop-color="#ffffff"/>
        <stop offset=".69" stop-color="#c9d1e0"/><stop offset="1" stop-color="#8a93a8"/>
      </linearGradient>
      <linearGradient id="${id}-ring" x1="0" y1="0" x2=".8" y2="1">
        <stop stop-color="#613260"/><stop offset=".28" stop-color="#301330"/>
        <stop offset=".65" stop-color="#1b0c2e"/><stop offset="1" stop-color="#522951"/>
      </linearGradient>
      <radialGradient id="${id}-disc">
        <stop stop-color="#402044"/><stop offset=".62" stop-color="#160c27"/><stop offset="1" stop-color="#070d24"/>
      </radialGradient>
      <linearGradient id="${id}-sweep">
        <stop stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".9"/>
        <stop offset="1" stop-color="#fff" stop-opacity="0"/>
      </linearGradient>
      <path id="${id}-top-arc" d="M 77 320 A 243 243 0 0 1 563 320"/>
      <path id="${id}-bottom-arc" d="M 77 320 A 243 243 0 0 0 563 320"/>
      <text id="${id}-word" x="320" y="350" text-anchor="middle" textLength="608"
        lengthAdjust="spacingAndGlyphs" class="emblem-word">CROREPATI</text>
      <clipPath id="${id}-word-clip"><use href="#${id}-word"/></clipPath>
    </defs>
    <circle cx="320" cy="324" r="278" fill="#060314" opacity=".6"/>
    <circle cx="320" cy="320" r="276" fill="url(#${id}-ring)" stroke="url(#${id}-silver)" stroke-width="2.5"/>
    <circle cx="320" cy="320" r="270" fill="none" stroke="#c7a367" stroke-opacity=".5" stroke-width="1"/>
    <circle cx="320" cy="320" r="216" fill="url(#${id}-disc)" stroke="#8fd8ff" stroke-width="4"/>
    <g class="emblem-rings">
      <circle cx="320" cy="320" r="225" fill="none" stroke="#a8a6bf" stroke-opacity=".45" stroke-width="1"/>
      <circle cx="320" cy="320" r="209" fill="none" stroke="#e0f6ff" stroke-opacity=".5" stroke-width="1"/>
      <g fill="none" stroke="#bce9ff" stroke-width="1" opacity=".72">${ticks}</g>
    </g>
    <g class="emblem-art">
    <path d="${strings}" fill="none" stroke="url(#${id}-gold)" stroke-width="1.15" opacity=".62"/>
    <circle cx="320" cy="320" r="83" fill="none" stroke="#e9bd57" stroke-opacity=".45"/>
    <circle cx="320" cy="320" r="69" fill="none" stroke="#e9bd57" stroke-opacity=".25"/>
    <g fill="url(#${id}-gold)" stroke="#f8d67c" stroke-width=".45">${notes}</g>
    </g>
    <g fill="url(#${id}-silver)" class="emblem-arc">
      <text font-size="32" letter-spacing="5.6" text-anchor="middle">
        <textPath href="#${id}-top-arc" startOffset="50%">KAUN BANEGA</textPath>
      </text>
      <text font-size="26" letter-spacing="3.6" text-anchor="middle">
        <textPath href="#${id}-bottom-arc" startOffset="50%">BOLLYWOOD EDITION</textPath>
      </text>
    </g>
    <g class="emblem-diamonds" fill="url(#${id}-gold)" stroke="#fff3b0" stroke-width="1">
      ${diamonds}
    </g>
    <path d="M 30 302 H610 M30 355 H610" stroke="#070414" stroke-width="8" opacity=".5"/>
    <use href="#${id}-word" transform="translate(0 5)" fill="#080513" stroke="#080513" stroke-width="8"/>
    <use href="#${id}-word" fill="url(#${id}-silver)" stroke="#eff4ff" stroke-width=".9" paint-order="stroke"/>
    <g clip-path="url(#${id}-word-clip)">
      <path class="emblem-shine" d="M-200 250h100l-45 120h-100Z" fill="url(#${id}-sweep)"/>
    </g>
    <path d="M 270 615 H302 l18-5 18 5 H370" fill="none" stroke="url(#${id}-gold)" stroke-width="1.5" opacity=".65"/>
  </svg>`;
}
