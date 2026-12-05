import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFfmpegArgs } from './ffmpegBuilder.ts';
import type { AudioRegion } from './types.ts';

test('buildFfmpegArgs performs pure stream copy when no edits exist', () => {
  const plan = buildFfmpegArgs({
    inputPath: '/tmp/in.mp4',
    outputPath: '/tmp/out.mp4',
    duration: 12,
    hasAudio: true,
    regions: [],
  });
  assert.equal(plan.isLosslessVideoCopy, true);
  assert.ok(plan.args.includes('-c') && plan.args.includes('copy'));
  assert.equal(plan.outputDuration, 12);
});

test('buildFfmpegArgs uses lossless -c:v copy when only muffle/beep/mute audio edits exist', () => {
  const regions: AudioRegion[] = [
    { id: 'r1', start: 4.2, end: 5.8, mode: 'muffle', label: '蒋委员长', intensity: 0.85, fadeMs: 30 },
    { id: 'r2', start: 8.5, end: 9.2, mode: 'beep', label: '敏感词', intensity: 0.7, fadeMs: 20 },
  ];
  const plan = buildFfmpegArgs({
    inputPath: '/tmp/in.mp4',
    outputPath: '/tmp/out.mp4',
    duration: 12,
    hasAudio: true,
    regions,
  });

  assert.equal(plan.isLosslessVideoCopy, true);
  assert.equal(plan.outputDuration, 12);

  const cvIdx = plan.args.indexOf('-c:v');
  assert.notEqual(cvIdx, -1);
  assert.equal(plan.args[cvIdx + 1], 'copy');

  const fcIdx = plan.args.indexOf('-filter_complex');
  assert.notEqual(fcIdx, -1);
  const fc = plan.args[fcIdx + 1];
  assert.match(fc, /lowpass=f=\d+:p=2:enable='between\(t,4\.200,5\.800\)'/);
  assert.match(fc, /sine=frequency=1000/);
  assert.match(fc, /amix=inputs=2:duration=first:normalize=0/);
});

test('buildFfmpegArgs builds trim+concat graph when cut regions exist alongside audio muffle', () => {
  const regions: AudioRegion[] = [
    { id: 'r1', start: 1.0, end: 2.0, mode: 'muffle', label: '人名', intensity: 0.8, fadeMs: 25 },
    { id: 'r2', start: 4.0, end: 6.0, mode: 'cut', label: '剪除片段', intensity: 0.8, fadeMs: 25 },
  ];
  const plan = buildFfmpegArgs({
    inputPath: '/tmp/in.mp4',
    outputPath: '/tmp/out.mp4',
    duration: 12,
    hasAudio: true,
    regions,
  });

  assert.equal(plan.isLosslessVideoCopy, false);
  assert.equal(plan.outputDuration, 10);

  const fcIdx = plan.args.indexOf('-filter_complex');
  const fc = plan.args[fcIdx + 1];
  assert.match(fc, /trim=start=0\.000:end=4\.000/);
  assert.match(fc, /trim=start=6\.000:end=12\.000/);
  assert.match(fc, /concat=n=2:v=1:a=1\[vout\]\[aout\]/);
});

test('buildFfmpegArgs rejects cutting entire video duration', () => {
  assert.throws(() =>
    buildFfmpegArgs({
      inputPath: '/tmp/in.mp4',
      outputPath: '/tmp/out.mp4',
      duration: 12,
      hasAudio: true,
      regions: [
        { id: 'r1', start: 0, end: 12, mode: 'cut', label: '全部', intensity: 1, fadeMs: 20 },
      ],
    }),
  );
});

test('buildFfmpegArgs ignores bypass regions for both lossless copy and cut-only exports', () => {
  const onlyBypass = buildFfmpegArgs({
    inputPath: '/tmp/in.mp4',
    outputPath: '/tmp/out.mp4',
    duration: 12,
    hasAudio: true,
    regions: [
      { id: 'r1', start: 2, end: 4, mode: 'bypass', label: '恢复原样', intensity: 0.85, fadeMs: 25 },
    ],
  });
  assert.equal(onlyBypass.isLosslessVideoCopy, true);
  assert.ok(onlyBypass.args.includes('-c') && onlyBypass.args.includes('copy'));

  const cutWithBypass = buildFfmpegArgs({
    inputPath: '/tmp/in.mp4',
    outputPath: '/tmp/out.mp4',
    duration: 12,
    hasAudio: true,
    regions: [
      { id: 'r1', start: 2, end: 4, mode: 'bypass', label: '保留这段', intensity: 0.85, fadeMs: 25 },
      { id: 'r2', start: 6, end: 8, mode: 'cut', label: '剪除', intensity: 0.85, fadeMs: 25 },
    ],
  });
  const fcIdx = cutWithBypass.args.indexOf('-filter_complex');
  assert.notEqual(fcIdx, -1);
  assert.doesNotMatch(cutWithBypass.args[fcIdx + 1], /lowpass|volume=volume=0|sine/);
  assert.equal(cutWithBypass.outputDuration, 10);
});

test('buildFfmpegArgs supports subclip split, unified aspect ratio scaling, and MP4 cover attachment', () => {
  const plan = buildFfmpegArgs({
    inputPath: '/tmp/in.mp4',
    outputPath: '/tmp/part2.mp4',
    duration: 12,
    hasAudio: true,
    regions: [
      { id: 'r1', start: 4.2, end: 5.8, mode: 'muffle', label: '蒋委员长', intensity: 0.85, fadeMs: 25 },
    ],
    clipStart: 3.5,
    clipEnd: 7.0,
    aspectRatio: '9:16',
    aspectFit: 'contain',
    coverImagePath: '/tmp/cover2.png',
  });

  assert.equal(plan.isLosslessVideoCopy, false);
  assert.equal(plan.outputDuration, 3.5);
  assert.ok(plan.args.includes('-ss') && plan.args.includes('3.500'));
  assert.ok(plan.args.includes('-disposition:v:1') && plan.args.includes('attached_pic'));

  const fcIdx = plan.args.indexOf('-filter_complex');
  const fc = plan.args[fcIdx + 1];
  assert.match(fc, /scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920/);
  // Region [4.2, 5.8] projected onto [3.5, 7.0] shifts to [0.700, 2.300]
  assert.match(fc, /between\(t,0\.700,2\.300\)/);
});
