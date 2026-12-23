// Draws the two recordings for ?view=sketch. They are drawings made here, not camera footage: node scripts/create-sketch-demos.mjs
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';

const svg = (body) => `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480" viewBox="0 0 640 480">${body.replace(/\n\s*/gu, '')}</svg>`;
const hash = (text) => `sha256:${createHash('sha256').update(text).digest('hex')}`;
const names = (ja, en, zh) => ({ ja, en, 'zh-CN': zh });
const region = (id, role, xyxy, name) => ({ id, role, xyxy, name });
const observation = (id, cameraId, second, calibrationRevision, picture, rest) => ({ id, contentHash: hash(picture), cameraId, capturedAt: `2026-12-12T01:02:${String(second).padStart(2, '0')}.000Z`, calibrationRevision, width: 640, height: 480, source: 'recorded', image: { mediaType: 'image/svg+xml', data: picture }, ...rest });

const desk = (cup, extra = '') => svg(`
  <rect width="640" height="480" fill="#d9c3a0"/><g stroke="#cdb48d" stroke-width="2"><path d="M0 96H640M0 192H640M0 288H640M0 384H640"/></g>
  <g><rect x="40" y="18" width="230" height="122" rx="8" fill="#5d6470"/><rect x="50" y="26" width="210" height="96" rx="3" fill="#39404c"/><g fill="#7a828f">${Array.from({ length: 27 }, (_, index) => `<rect x="${60 + index % 9 * 22}" y="${36 + Math.floor(index / 9) * 26}" width="17" height="19" rx="3"/>`).join('')}</g></g>
  <g><rect x="372" y="192" width="148" height="138" rx="12" fill="#f3efe6" stroke="#c9c0ae" stroke-width="3"/><rect x="386" y="206" width="120" height="110" rx="8" fill="none" stroke="#ddd5c4" stroke-width="2"/></g>
  <rect x="362" y="362" width="160" height="88" rx="6" fill="#9fb8ad" stroke="#86a195" stroke-width="3"/>
  <g><ellipse cx="322" cy="240" rx="32" ry="52" fill="#b98a72" opacity=".35"/><circle cx="320" cy="235" r="29" fill="#7fa7bd" stroke="#5d879e" stroke-width="3"/><circle cx="320" cy="235" r="13" fill="#4f7387"/><g fill="#6f9a5c"><ellipse cx="308" cy="210" rx="8" ry="19" transform="rotate(-30 308 210)"/><ellipse cx="334" cy="208" rx="8" ry="19" transform="rotate(25 334 208)"/><ellipse cx="320" cy="263" rx="8" ry="19"/></g></g>
  <g transform="translate(${cup[0] - 120} ${cup[1] - 180})"><ellipse cx="172" cy="248" rx="44" ry="42" fill="#8d7a5c" opacity=".35"/><path d="M200 218q24 2 20 20t-24 18" fill="none" stroke="#c65b44" stroke-width="9"/><circle cx="164" cy="235" r="43" fill="#d96f56" stroke="#b9543d" stroke-width="3"/><circle cx="164" cy="235" r="32" fill="#5a3524"/><path d="M144 222q20-14 38 0" fill="none" stroke="#8a5a40" stroke-width="4"/></g>${extra}`);
const hand = '<path d="M0 330q60-14 96-52q16-14 28 0q10 14-8 30q-46 52-116 74z" fill="#e8b996" stroke="#cf9a75" stroke-width="3"/>';
const cupRegions = ([x, y]) => [
  region('cup', 'object', [x, y, x + 100, y + 110], names('カップ', 'Cup', '杯子')), region('handle', 'grasp', [x + 74, y + 34, x + 102, y + 80], names('取っ手', 'Handle', '杯把')),
  region('plant', 'keepout', [286, 180, 352, 290], names('植木鉢', 'Plant', '盆栽')), region('tray', 'free', [372, 192, 520, 330], names('トレイ', 'Tray', '托盘')), region('mat', 'free', [362, 362, 522, 450], names('マット', 'Mat', '垫子')),
];
const depth = { columns: 8, rows: 6, metres: Array.from({ length: 48 }, (_, index) => Math.round((0.9 + Math.floor(index / 8) * 0.02) * 1000) / 1000) };
const camera = { depth, intrinsics: { fx: 600, fy: 600, cx: 320, cy: 240 }, extrinsic: [0, -1, 0, 0.45, -1, 0, 0, 0, 0, 0, -1, 1, 0, 0, 0, 1], frame: 'base_link', state: [0, -0.4, 0, 1.2, 0, 0.8, 0, 0.04] };
const { depth: _depth, ...withoutDepth } = camera;
const start = [120, 180]; const moved = [150, 200];
const lost = observation('obs-0043', 'base-camera', 5, 3, desk(start, '<rect width="1" height="1"/>'), { regions: [], ...camera });
const cup = {
  kind: 'astra-sketch-recording', id: 'desk', taskId: 'place-cup', stepId: 'step-02', mode: 'cartesian-intent', referenceId: 'obs-0042',
  name: names('机の上のカップを移す', 'Move a cup on a desk', '移动桌上的杯子'), instruction: names('カップを右の空いた場所へ置く', 'Put the cup in the free place on the right', '把杯子放到右侧空位'),
  patch: [
    { op: 'add', primitive: { id: 'target-box', kind: 'box', role: 'target', xyxy: [120, 180, 220, 290] } }, { op: 'add', primitive: { id: 'goal-point', kind: 'point', role: 'goal', xy: [430, 260] } },
    { op: 'add-relation', relation: { id: 'move-01', kind: 'move-to', from: 'target-box', to: 'goal-point' } },
  ],
  observations: [
    observation('obs-0041', 'base-camera', 1, 3, desk(start, hand), { regions: cupRegions(start), ...camera }), observation('obs-0042', 'base-camera', 3, 3, desk(start), { regions: cupRegions(start), ...camera }),
    { ...lost, image: null },
    observation('obs-0044', 'base-camera', 7, 3, desk(moved), { regions: cupRegions(moved), ...withoutDepth }), observation('obs-0045', 'base-camera', 15, 4, desk(moved, '<rect width="640" height="480" fill="#fff" opacity=".12"/>'), { regions: cupRegions(moved), ...camera }),
  ],
};

const plant = (needle, shift = 0) => svg(`
  <rect width="640" height="480" fill="#cfd6d8"/><rect y="400" width="640" height="80" fill="#aab3b5"/><g transform="translate(${shift} 0)">
  <g fill="#8a979c" stroke="#707d82" stroke-width="3"><rect x="-40" y="236" width="720" height="48"/><rect x="140" y="110" width="40" height="130"/><rect x="430" y="284" width="44" height="130"/></g>
  <g><circle cx="160" cy="100" r="58" fill="#f8f8f5" stroke="#4d565a" stroke-width="8"/><path d="M122 128A47 47 0 1 1 198 128" fill="none" stroke="#7fb3a8" stroke-width="7"/><path d="M196 74A47 47 0 0 1 198 128" fill="none" stroke="#c0392b" stroke-width="7"/><path d="M160 100L160 62" stroke="#1f1f1d" stroke-width="5" stroke-linecap="round" transform="rotate(${needle} 160 100)"/><circle cx="160" cy="100" r="7" fill="#1f1f1d"/></g>
  <g><rect x="296" y="196" width="28" height="60" fill="#707d82"/><circle cx="310" cy="176" r="46" fill="none" stroke="#b9543d" stroke-width="13"/><path d="M310 132V220M266 176H354" stroke="#b9543d" stroke-width="9"/><circle cx="310" cy="176" r="11" fill="#8f3e2c"/></g>
  <g><rect x="416" y="210" width="72" height="100" rx="6" fill="#98a5aa" stroke="#707d82" stroke-width="3"/><g fill="#4d565a"><circle cx="432" cy="228" r="8"/><circle cx="472" cy="228" r="8"/><circle cx="432" cy="292" r="8"/><circle cx="472" cy="292" r="8"/></g><path d="M470 300q8 16 4 34" stroke="#7c5a3a" stroke-width="5" fill="none"/></g>
  <g><rect x="540" y="322" width="84" height="52" rx="4" fill="#e9e2c8" stroke="#a89f7e" stroke-width="3"/><path d="M552 338H612M552 350H600M552 362H608" stroke="#8a8263" stroke-width="4"/></g></g>`);
const plantRegions = (shift = 0) => [
  region('gauge', 'inspect', [98 + shift, 38, 222 + shift, 162], names('圧力計', 'Pressure gauge', '压力表')), region('valve', 'inspect', [256 + shift, 122, 364 + shift, 256], names('バルブ', 'Valve', '阀门')),
  region('flange', 'inspect', [412 + shift, 206, 492 + shift, 336], names('フランジ', 'Flange', '法兰')), region('plate', 'inspect', [536 + shift, 318, 628 + shift, 378], names('銘板', 'Name plate', '铭牌')),
];
const inspection = {
  kind: 'astra-sketch-recording', id: 'pipes', taskId: 'choose-target', stepId: 'step-01', mode: 'handoff', referenceId: 'obs-0102',
  name: names('検査する場所を選ぶ', 'Choose what to inspect', '选择检查位置'), instruction: names('配管のうち1か所を検査へ回す', 'Send one part of the piping to inspection', '将管道中的一处送检'), patch: [],
  observations: [
    observation('obs-0101', 'walk-camera', 1, 1, plant(-40, -30), { regions: plantRegions(-30).slice(0, 3) }), observation('obs-0102', 'walk-camera', 4, 1, plant(20), { regions: plantRegions() }), observation('obs-0103', 'walk-camera', 7, 1, plant(95), { regions: plantRegions() }),
  ],
};
for (const [name, value] of Object.entries({ cup, inspection })) await writeFile(new URL(`../public/demos/sketch-${name}.json`, import.meta.url), `${JSON.stringify(value)}\n`);
