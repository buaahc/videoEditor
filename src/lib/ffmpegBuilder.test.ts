import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFfmpegArgs, buildSegmentProcessedAudioArgs, COVER_AI_OPENING_HOLD_SECONDS } from './ffmpegBuilder.ts';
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
  assert.match(fc, /asplit=2\[muf_dry\]\[muf_wet_0\]/);
  assert.match(fc, /lowpass=f=\d+:p=2/);
  assert.doesNotMatch(fc, /lowpass=[^,;]*enable=/);
  assert.doesNotMatch(fc, /normalize=0/);
  assert.match(fc, /between\(t,4\.200,5\.800\)/);
  assert.match(fc, /sine=frequency=1000/);
  assert.match(fc, /amix=inputs=2:duration=first,volume=2/);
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

test('buildFfmpegArgs synthesizes default 16:9 MP4 video for untouched audio-only MP3 input', () => {
  const plan = buildFfmpegArgs({
    inputPath: '/tmp/speech.mp3',
    outputPath: '/tmp/out.mp4',
    duration: 18,
    hasVideo: false,
    hasAudio: true,
    regions: [],
  });

  assert.equal(plan.isLosslessVideoCopy, false);
  assert.equal(plan.outputDuration, 18);
  assert.ok(plan.args.includes('libx264'));
  assert.ok(plan.args.includes('aac'));
  assert.ok(plan.args.includes('-movflags') && plan.args.includes('+faststart'));
  const fcIdx = plan.args.indexOf('-filter_complex');
  assert.match(plan.args[fcIdx + 1], /color=c=0x0F1115:s=1920x1080:r=30:d=18\.000/);
});

test('buildFfmpegArgs encodes audio-only MP3 to vertical 9:16 MP4 when muffle/beep regions exist', () => {
  const plan = buildFfmpegArgs({
    inputPath: '/tmp/speech.mp3',
    outputPath: '/tmp/out.mp4',
    duration: 15,
    hasVideo: false,
    hasAudio: true,
    aspectRatio: '9:16',
    regions: [
      { id: 'a1', start: 2.0, end: 3.5, mode: 'muffle', label: '模糊片段', intensity: 0.85, fadeMs: 25 },
      { id: 'a2', start: 6.0, end: 7.0, mode: 'beep', label: '消音', intensity: 0.8, fadeMs: 25 },
    ],
  });

  assert.equal(plan.outputDuration, 15);
  assert.ok(plan.args.includes('libx264'));
  assert.ok(plan.args.includes('aac'));
  assert.ok(!plan.args.includes('-vn'));

  const fcIdx = plan.args.indexOf('-filter_complex');
  assert.notEqual(fcIdx, -1);
  const fc = plan.args[fcIdx + 1];
  assert.match(fc, /asplit=2\[muf_dry\]\[muf_wet_0\]/);
  assert.match(fc, /lowpass=f=\d+:p=2/);
  assert.match(fc, /between\(t,2\.000,3\.500\)/);
  assert.doesNotMatch(fc, /lowpass=[^,;]*enable=/);
  assert.match(fc, /sine=frequency=1000/);
  assert.match(fc, /color=c=0x0F1115:s=1080x1920:r=30:d=15\.000/);
});

test('buildFfmpegArgs trims and concatenates audio-only MP3 into trimmed MP4 video when cut regions exist', () => {
  const plan = buildFfmpegArgs({
    inputPath: '/tmp/speech.mp3',
    outputPath: '/tmp/out.mp4',
    duration: 12,
    hasVideo: false,
    hasAudio: true,
    aspectRatio: '1:1',
    regions: [
      { id: 'a1', start: 1.0, end: 2.0, mode: 'muffle', label: '模糊', intensity: 0.8, fadeMs: 25 },
      { id: 'a2', start: 4.0, end: 6.0, mode: 'cut', label: '剪除', intensity: 0.8, fadeMs: 25 },
    ],
  });

  assert.equal(plan.outputDuration, 10);
  assert.ok(plan.args.includes('libx264'));
  assert.ok(plan.args.includes('aac'));

  const fcIdx = plan.args.indexOf('-filter_complex');
  const fc = plan.args[fcIdx + 1];
  assert.match(fc, /atrim=start=0\.000:end=4\.000/);
  assert.match(fc, /atrim=start=6\.000:end=12\.000/);
  assert.match(fc, /concat=n=2:v=0:a=1\[aout\]/);
  assert.match(fc, /color=c=0x0F1115:s=1080x1080:r=30:d=10\.000/);
});

test('buildFfmpegArgs supports audio-only MP3 subclip split with cover image as MP4 video frame', () => {
  const plan = buildFfmpegArgs({
    inputPath: '/tmp/speech.mp3',
    outputPath: '/tmp/part1.mp4',
    duration: 12,
    hasVideo: false,
    hasAudio: true,
    aspectRatio: '9:16',
    aspectFit: 'cover',
    regions: [
      { id: 'a1', start: 4.0, end: 5.5, mode: 'mute', label: '静音', intensity: 0.85, fadeMs: 25 },
    ],
    clipStart: 3.0,
    clipEnd: 8.0,
    coverImagePath: '/tmp/album.png',
  });

  assert.equal(plan.outputDuration, 5);
  assert.ok(plan.args.includes('-ss') && plan.args.includes('3.000'));
  assert.ok(plan.args.includes('-loop') && plan.args.includes('1'));
  assert.ok(plan.args.includes('libx264') && plan.args.includes('aac'));
  const fcIdx = plan.args.indexOf('-filter_complex');
  assert.match(plan.args[fcIdx + 1], /between\(t,1\.000,2\.500\)/);
  assert.match(
    plan.args[fcIdx + 1],
    /\[1:v\]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920/,
  );
});

test('buildSegmentProcessedAudioArgs extracts subclip audio while preserving muffle and cut regions', () => {
  const plan = buildSegmentProcessedAudioArgs({
    inputPath: '/tmp/history.mp3',
    outputAudioPath: '/tmp/seg_audio.m4a',
    duration: 600,
    hasAudio: true,
    clipStart: 60,
    clipEnd: 420,
    regions: [
      { id: 'm1', start: 70, end: 75, mode: 'muffle', label: '模糊', intensity: 0.85, fadeMs: 25 },
      { id: 'c1', start: 100, end: 120, mode: 'cut', label: '剪除', intensity: 0.85, fadeMs: 25 },
    ],
  });

  assert.equal(plan.outputDuration, 340);
  assert.ok(plan.args.includes('-vn'));
  assert.ok(plan.args.includes('aac'));
  const fcIdx = plan.args.indexOf('-filter_complex');
  assert.notEqual(fcIdx, -1);
  assert.match(plan.args[fcIdx + 1], /between\(t,10\.000,15\.000\)/);
  assert.match(plan.args[fcIdx + 1], /atrim=start=0\.000:end=40\.000/);
  assert.match(plan.args[fcIdx + 1], /atrim=start=60\.000:end=360\.000/);
});

test('buildFfmpegArgs pairs static cover with AI replacement voiceover for audio-only MP4 export without images', () => {
  const plan = buildFfmpegArgs({
    inputPath: '/tmp/history.mp3',
    outputPath: '/tmp/out_ai_cover.mp4',
    duration: 600,
    hasVideo: false,
    hasAudio: true,
    regions: [],
    clipStart: 60,
    clipEnd: 120,
    aspectRatio: '9:16',
    aspectFit: 'cover',
    coverImagePath: '/tmp/cover.png',
    replacementAudioPath: '/tmp/ai_voiceover.m4a',
    replacementAudioDuration: 54.5,
    voiceModeLabel: 'AI · 沉稳男声',
  });

  assert.equal(plan.outputDuration, 54.5);
  assert.ok(plan.args.includes('/tmp/ai_voiceover.m4a'));
  assert.ok(!plan.args.includes('/tmp/history.mp3'));
  assert.ok(plan.args.includes('/tmp/cover.png'));
  assert.ok(plan.args.includes('stillimage'));
  const fcIdx = plan.args.indexOf('-filter_complex');
  assert.match(plan.args[fcIdx + 1], /trim=duration=54\.500/);
  assert.match(plan.summary, /AI · 沉稳男声/);
  assert.match(plan.summary, /不生图/);
});

test('buildFfmpegArgs replaces video audio with AI voiceover and clones tail frame when AI voice is longer', () => {
  const plan = buildFfmpegArgs({
    inputPath: '/tmp/reel.mp4',
    outputPath: '/tmp/out_ai_video.mp4',
    duration: 12,
    hasVideo: true,
    hasAudio: true,
    regions: [],
    clipStart: 0,
    clipEnd: 5,
    replacementAudioPath: '/tmp/ai_voiceover.m4a',
    replacementAudioDuration: 6.4,
    voiceModeLabel: 'AI · 知性女声',
  });

  assert.equal(plan.outputDuration, 6.4);
  assert.ok(plan.args.includes('/tmp/ai_voiceover.m4a'));
  assert.ok(plan.args.includes('1:a:0'));
  const fcIdx = plan.args.indexOf('-filter_complex');
  assert.notEqual(fcIdx, -1);
  assert.match(plan.args[fcIdx + 1], /tpad=stop_mode=clone:stop_duration=1\.400/);
  assert.match(plan.summary, /AI · 知性女声/);
});

test('buildFfmpegArgs avoids redundant upscaling and keeps lossless copy when source already matches target aspect ratio', () => {
  // 720x1280 is already 9:16 -> no redundant scale=1080:1920, instant stream copy!
  const matching = buildFfmpegArgs({
    inputPath: '/tmp/vertical.mp4',
    outputPath: '/tmp/out.mp4',
    duration: 560,
    sourceWidth: 720,
    sourceHeight: 1280,
    hasAudio: true,
    regions: [],
    aspectRatio: '9:16',
    aspectFit: 'contain',
  });
  assert.equal(matching.isLosslessVideoCopy, true);
  assert.ok(matching.args.includes('copy'));
  assert.equal(matching.args.includes('-filter_complex'), false);

  // 1280x720 exported to 9:16 -> ratio differs, must apply scale+pad filter
  const mismatched = buildFfmpegArgs({
    inputPath: '/tmp/landscape.mp4',
    outputPath: '/tmp/out2.mp4',
    duration: 20,
    sourceWidth: 1280,
    sourceHeight: 720,
    hasAudio: true,
    regions: [],
    aspectRatio: '9:16',
    aspectFit: 'contain',
  });
  assert.equal(mismatched.isLosslessVideoCopy, false);
  const fcIdx = mismatched.args.indexOf('-filter_complex');
  assert.notEqual(fcIdx, -1);
  assert.match(mismatched.args[fcIdx + 1], /scale=1080:1920/);
});

test('buildFfmpegArgs uses fast 2fps ultrafast stillimage preset for long audio-only MP4 exports (>30s)', () => {
  const longAudio = buildFfmpegArgs({
    inputPath: '/tmp/podcast.mp3',
    outputPath: '/tmp/podcast.mp4',
    duration: 600,
    hasVideo: false,
    hasAudio: true,
    aspectRatio: '9:16',
    regions: [],
  });
  assert.ok(longAudio.args.includes('ultrafast'));
  const fcIdx = longAudio.args.indexOf('-filter_complex');
  assert.match(longAudio.args[fcIdx + 1], /r=2:d=600\.000/);
});

test('buildFfmpegArgs burns custom cover into opening frames (t < 0.25s) AND attaches MP4 cover metadata for both cut and non-cut videos', () => {
  // 1. Cut + muffle + matching 9:16 720x1280 source + cover
  const cutWithCover = buildFfmpegArgs({
    inputPath: '/tmp/vertical.mp4',
    outputPath: '/tmp/out_cover_cut.mp4',
    duration: 561,
    sourceWidth: 720,
    sourceHeight: 1280,
    hasAudio: true,
    aspectRatio: '9:16',
    aspectFit: 'contain',
    coverImagePath: '/tmp/cover.png',
    regions: [
      { id: 'c1', start: 140, end: 147, mode: 'cut', label: '剪除', intensity: 0.85, fadeMs: 25 },
      { id: 'm1', start: 480, end: 486, mode: 'muffle', label: '模糊', intensity: 0.85, fadeMs: 25 },
    ],
  });
  const cutFc = cutWithCover.args[cutWithCover.args.indexOf('-filter_complex') + 1];
  assert.match(cutFc, /\[1:v\]scale=720:1280:force_original_aspect_ratio=decrease/);
  assert.match(cutFc, /overlay=0:0:enable='lt\(t,0\.250\)':eof_action=repeat\[vout\]/);
  assert.ok(cutWithCover.args.includes('attached_pic'));

  // 2. Full video with no edits except cover -> burns cover onto opening frames too
  const plainWithCover = buildFfmpegArgs({
    inputPath: '/tmp/vertical.mp4',
    outputPath: '/tmp/out_cover_plain.mp4',
    duration: 30,
    sourceWidth: 720,
    sourceHeight: 1280,
    hasAudio: true,
    aspectRatio: '9:16',
    aspectFit: 'contain',
    coverImagePath: '/tmp/cover.png',
    regions: [],
  });
  assert.equal(plainWithCover.isLosslessVideoCopy, false);
  const plainFc = plainWithCover.args[plainWithCover.args.indexOf('-filter_complex') + 1];
  assert.match(plainFc, /overlay=0:0:enable='lt\(t,0\.250\)':eof_action=repeat\[vout\]/);
  assert.ok(plainWithCover.args.includes('attached_pic'));
});

test('buildFfmpegArgs holds custom cover for at least 2 seconds on AI voiceover video exports', () => {
  assert.ok(COVER_AI_OPENING_HOLD_SECONDS >= 2);
  const aiVideoWithCover = buildFfmpegArgs({
    inputPath: '/tmp/reel.mp4',
    outputPath: '/tmp/out_ai_video_cover.mp4',
    duration: 15,
    sourceWidth: 720,
    sourceHeight: 1280,
    hasVideo: true,
    hasAudio: true,
    regions: [],
    clipStart: 0,
    clipEnd: 10,
    aspectRatio: '9:16',
    aspectFit: 'contain',
    coverImagePath: '/tmp/cover.png',
    replacementAudioPath: '/tmp/ai_voiceover.m4a',
    replacementAudioDuration: 10,
    voiceModeLabel: 'AI · 沉稳男声',
  });
  const fc = aiVideoWithCover.args[aiVideoWithCover.args.indexOf('-filter_complex') + 1];
  assert.match(fc, /overlay=0:0:enable='lt\(t,2\.000\)':eof_action=repeat\[vout\]/);
  assert.ok(aiVideoWithCover.args.includes('attached_pic'));
  assert.equal(aiVideoWithCover.args.includes('-shortest'), false);
  assert.ok(aiVideoWithCover.args.includes('-t'));
  assert.ok(aiVideoWithCover.args.includes('10.000'));
});




