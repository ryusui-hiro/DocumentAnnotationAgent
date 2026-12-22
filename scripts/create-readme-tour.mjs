// Builds the README tour video from real screenshots of the published app.
// usage: node scripts/create-readme-tour.mjs <scenes.json>
// scenes.json: { "scenes": [{ "image": "path.png", "caption": "text", "seconds": 3.5, "focus": { "x": 0.5, "y": 0.5, "scale": 1.15 } }] }
// Writes docs/media/astra-tour.mp4, docs/media/astra-tour.gif and docs/media/astra-tour.json.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const manifestPath = resolve(process.argv[2] ?? 'output/tour/scenes.json');
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
const scenes = manifest.scenes;
if (!Array.isArray(scenes) || scenes.length < 2) throw new Error('The tour needs at least two scenes.');
const root = dirname(manifestPath);
const out = resolve('docs/media');
await mkdir(out, { recursive: true });
const width = 1440; const height = 810; const fps = 30; const fade = 0.5;
const font = '/usr/share/fonts/opentype/inter/Inter-SemiBold.otf';
const work = await mkdtemp(join(tmpdir(), 'astra-tour-'));

function run(args) {
  const result = spawnSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args], { stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`ffmpeg failed: ${args.slice(-1)[0]}`);
}
const escapeText = (text) => text.replace(/\\/g, '\\\\').replace(/'/g, '\u2019').replace(/:/g, '\\:').replace(/%/g, '\\%');

try {
  // Renders every scene, cross-fades them and writes one video. The GIF uses still scenes (no push-in), which keeps it small.
  async function render(name, { motion, crf }) {
    const clips = [];
    for (const [index, scene] of scenes.entries()) {
      const seconds = scene.seconds ?? 3.5; const frames = Math.round(seconds * fps);
      const focus = scene.focus ?? { x: 0.5, y: 0.5, scale: 1.06 };
      const scale = motion ? Math.max(1, focus.scale ?? 1.06) : 1;
      // A slow push towards the focus point; zoompan works on the scaled-up still.
      const zoom = `zoompan=z='1+(${scale - 1})*on/${frames}':x='(iw-iw/zoom)*${focus.x}':y='(ih-ih/zoom)*${focus.y}':d=${frames}:s=${width}x${height}:fps=${fps}`;
      const caption = escapeText(scene.caption ?? '');
      const text = caption ? `,drawbox=x=0:y=ih-92:w=iw:h=92:color=0x1f1f1d@0.82:t=fill,drawtext=fontfile=${font}:text='${caption}':fontcolor=white:fontsize=34:x=(w-text_w)/2:y=h-62` : '';
      const clip = join(work, `${name}-${index}.mp4`);
      run(['-loop', '1', '-i', resolve(root, scene.image), '-vf', `scale=${width * 2}:${height * 2}:force_original_aspect_ratio=increase,crop=${width * 2}:${height * 2},${zoom}${text},format=yuv420p`, '-frames:v', String(frames), '-c:v', 'libx264', '-preset', 'slow', '-crf', '18', clip]);
      clips.push({ clip, seconds: frames / fps });
    }
    const inputs = clips.flatMap(({ clip }) => ['-i', clip]);
    let filter = ''; let last = '[0:v]'; let offset = 0;
    for (let index = 1; index < clips.length; index += 1) {
      offset += clips[index - 1].seconds - fade;
      const label = index === clips.length - 1 ? '[v]' : `[x${index}]`;
      filter += `${last}[${index}:v]xfade=transition=fade:duration=${fade}:offset=${offset.toFixed(3)}${label};`;
      last = label;
    }
    const target = join(name === 'tour' ? out : work, `astra-${name}.mp4`);
    run([...inputs, '-filter_complex', filter.replace(/;$/, ''), '-map', '[v]', '-c:v', 'libx264', '-preset', 'slow', '-crf', String(crf), '-pix_fmt', 'yuv420p', '-movflags', '+faststart', target]);
    return target;
  }
  const mp4 = await render('tour', { motion: true, crf: 27 });
  const still = await render('still', { motion: false, crf: 18 });
  const gif = join(out, 'astra-tour.gif');
  run(['-i', still, '-filter_complex', 'fps=8,scale=800:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle', '-loop', '0', gif]);
  const sources = [];
  for (const scene of scenes) sources.push({ caption: scene.caption ?? '', sha256: createHash('sha256').update(await readFile(resolve(root, scene.image))).digest('hex') });
  await writeFile(join(out, 'astra-tour.json'), `${JSON.stringify({ source: manifest.source ?? 'Screenshots of the published GitHub Pages app', capturedAt: manifest.capturedAt ?? '', width, height, fps, crossFadeSeconds: fade, mp4Bytes: (await stat(mp4)).size, gifBytes: (await stat(gif)).size, scenes: sources }, null, 2)}\n`);
  console.log(`Wrote ${mp4} and ${gif}.`);
} finally {
  await rm(work, { recursive: true, force: true });
}
