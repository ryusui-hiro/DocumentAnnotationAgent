// Builds the README tour video from real screenshots of the published app.
// usage: node scripts/create-readme-tour.mjs <scenes.json>
// scenes.json: { "scenes": [{ "image": "path.png", "caption": "text", "seconds": 3.5 }] }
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
const width = 1440; const shot = 796; const band = 100; const height = shot + band; const fps = 30; const fade = 0.5;
const font = '/usr/share/fonts/opentype/inter/Inter-SemiBold.otf';
const work = await mkdtemp(join(tmpdir(), 'astra-tour-'));

function run(args) {
  const result = spawnSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args], { stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`ffmpeg failed: ${args.slice(-1)[0]}`);
}
const escapeText = (text) => text.replace(/\\/g, '\\\\').replace(/'/g, '\u2019').replace(/:/g, '\\:').replace(/%/g, '\\%');

try {
  // Renders every scene, cross-fades them and writes one video. Scenes are held still, which keeps the GIF small.
  async function render(name, { crf }) {
    const clips = [];
    for (const [index, scene] of scenes.entries()) {
      const seconds = scene.seconds ?? 3.5; const frames = Math.round(seconds * fps);
      // The whole screen stays in frame; the caption sits in its own band below it, so it never covers the app.
      const caption = escapeText(scene.caption ?? '');
      const text = caption ? `,drawtext=fontfile=${font}:text='${caption}':fontcolor=white:fontsize=34:x=(w-text_w)/2:y=${shot}+(${band}-text_h)/2` : '';
      const filter = `scale=${width}:${shot}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:0:color=0x1f1f1d${text},fps=${fps},format=yuv420p`;
      const clip = join(work, `${name}-${index}.mp4`);
      run(['-loop', '1', '-framerate', String(fps), '-i', resolve(root, scene.image), '-vf', filter, '-frames:v', String(frames), '-c:v', 'libx264', '-preset', 'slow', '-crf', '18', clip]);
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
  const mp4 = await render('tour', { crf: 24 });
  const gif = join(out, 'astra-tour.gif');
  run(['-i', mp4, '-filter_complex', 'fps=8,scale=800:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle', '-loop', '0', gif]);
  const sources = [];
  for (const scene of scenes) sources.push({ caption: scene.caption ?? '', sha256: createHash('sha256').update(await readFile(resolve(root, scene.image))).digest('hex') });
  await writeFile(join(out, 'astra-tour.json'), `${JSON.stringify({ source: manifest.source ?? 'Screenshots of the published GitHub Pages app', capturedAt: manifest.capturedAt ?? '', width, height, fps, crossFadeSeconds: fade, mp4Bytes: (await stat(mp4)).size, gifBytes: (await stat(gif)).size, scenes: sources }, null, 2)}\n`);
  console.log(`Wrote ${mp4} and ${gif}.`);
} finally {
  await rm(work, { recursive: true, force: true });
}
