#!/usr/bin/env node
// Renders public/demos/video-veteran-sample.mp4 from src/videoSample.ts.
// The app regenerates the matching ground-truth skeleton from the same
// generator, so the video and its keypoints stay in step.
//   node --import tsx scripts/create-video-demo.mjs
// Requires ffmpeg on PATH.
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { createSampleClip, sampleFrameSvg, sampleVideo } from '../src/videoSample.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const output = join(root, 'public', 'demos', sampleVideo.fileName);
await mkdir(dirname(output), { recursive: true });
const clip = createSampleClip();
const ffmpeg = spawn('ffmpeg', [
  '-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${sampleVideo.width}x${sampleVideo.height}`, '-r', String(sampleVideo.fps), '-i', '-',
  '-c:v', 'libx264', '-preset', 'slow', '-crf', '30', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-an',
  '-metadata', 'title=Astra Annotator video sample (synthetic, CC0)', output,
], { stdio: ['pipe', 'inherit', 'inherit'] });
const finished = new Promise((resolve, reject) => { ffmpeg.once('error', reject); ffmpeg.once('exit', (code) => code === 0 ? resolve() : reject(new Error(`ffmpeg exited with ${code}`))); });
for (let frame = 0; frame < clip.pixelFrames.length; frame++) {
  const rgb = await sharp(Buffer.from(sampleFrameSvg(clip, frame))).removeAlpha().raw().toBuffer();
  if (!ffmpeg.stdin.write(rgb)) await new Promise((resolve) => ffmpeg.stdin.once('drain', resolve));
}
ffmpeg.stdin.end();
await finished;
console.log(`Wrote ${output} (${clip.pixelFrames.length} frames, ${clip.durationS.toFixed(1)} s)`);
