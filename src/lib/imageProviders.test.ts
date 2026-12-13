import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFalImagePayload,
  buildLocalOpenAiImagePayload,
  buildLocalWebUiImagePayload,
  buildProviderStatusList,
  buildSiliconFlowImagePayload,
  extractExternalImageFromPayload,
  formatUpstreamProviderError,
  isAllowedLocalResultImageUrl,
  isSafeExternalImageUrl,
  normalizeApiSecretValue,
  normalizeDocumentaryImageProvider,
  normalizeSiliconFlowBaseUrl,
  resolveEffectiveLocalImageApiUrl,
  resolveLocalImageEndpoints,
  resolveOpenSourceImageSize,
} from './imageProviders.ts';

test('normalizeDocumentaryImageProvider validates known providers and defaults safely to gemini', () => {
  assert.equal(normalizeDocumentaryImageProvider('gemini'), 'gemini');
  assert.equal(
    normalizeDocumentaryImageProvider('siliconflow_flux_schnell'),
    'siliconflow_flux_schnell',
  );
  assert.equal(normalizeDocumentaryImageProvider('fal_flux_klein'), 'fal_flux_klein');
  assert.equal(normalizeDocumentaryImageProvider('local_sd'), 'local_sd');
  assert.equal(normalizeDocumentaryImageProvider('hybrid_gemini_local'), 'hybrid_gemini_local');
  assert.equal(normalizeDocumentaryImageProvider('unknown_model'), 'gemini');
  assert.equal(normalizeDocumentaryImageProvider(undefined), 'gemini');
});

test('resolveOpenSourceImageSize produces 64px-aligned dimensions for every export aspect ratio', () => {
  const ratios = ['9:16', '16:9', '3:4', '4:3', '1:1', 'original'] as const;
  for (const ratio of ratios) {
    const dims = resolveOpenSourceImageSize(ratio);
    assert.equal(dims.width % 64, 0, `${ratio} width should be 64px-aligned`);
    assert.equal(dims.height % 64, 0, `${ratio} height should be 64px-aligned`);
    assert.equal(dims.sizeString, `${dims.width}x${dims.height}`);
  }
  assert.equal(resolveOpenSourceImageSize('9:16').sizeString, '768x1344');
  assert.equal(resolveOpenSourceImageSize('16:9').sizeString, '1344x768');
});

test('buildSiliconFlowImagePayload and buildFalImagePayload match upstream schemas', () => {
  const sfKolors = buildSiliconFlowImagePayload({
    modelId: 'Kwai-Kolors/Kolors',
    prompt: 'Eighth Route Army marching in mountain mist',
    aspectRatio: '9:16',
  });
  assert.equal(sfKolors.model, 'Kwai-Kolors/Kolors');
  assert.equal(sfKolors.image_size, '768x1344');
  assert.equal(sfKolors.num_inference_steps, 20);
  assert.equal(sfKolors.guidance_scale, 7.5);

  const sfZImage = buildSiliconFlowImagePayload({
    modelId: 'Tongyi-MAI/Z-Image-Turbo',
    prompt: 'Archival steam train crossing stone bridge',
    aspectRatio: '16:9',
  });
  assert.equal(sfZImage.model, 'Tongyi-MAI/Z-Image-Turbo');
  assert.equal(sfZImage.image_size, '1344x768');
  assert.equal(sfZImage.num_inference_steps, 8);

  const falKlein = buildFalImagePayload({
    modelId: 'fal-ai/flux-2/klein/9b',
    prompt: 'Historic courtyard at dusk',
    aspectRatio: '9:16',
  });
  assert.deepEqual(falKlein.image_size, { width: 768, height: 1344 });
  assert.equal(falKlein.output_format, 'jpeg');
});

test('resolveLocalImageEndpoints normalizes localhost, tunnel HTTPS, and suffix paths cleanly', () => {
  const local = resolveLocalImageEndpoints('http://127.0.0.1:1234/');
  assert.deepEqual(local, {
    rootUrl: 'http://127.0.0.1:1234',
    openaiImagesUrl: 'http://127.0.0.1:1234/v1/images/generations',
    webuiTxt2ImgUrl: 'http://127.0.0.1:1234/sdapi/v1/txt2img',
    modelsProbeUrl: 'http://127.0.0.1:1234/v1/models',
  });

  const tunnelWithSuffix = resolveLocalImageEndpoints(
    '"https://abc-123.trycloudflare.com/v1/images/generations"',
  );
  assert.equal(tunnelWithSuffix?.rootUrl, 'https://abc-123.trycloudflare.com');
  assert.equal(
    tunnelWithSuffix?.openaiImagesUrl,
    'https://abc-123.trycloudflare.com/v1/images/generations',
  );
  assert.equal(
    tunnelWithSuffix?.webuiTxt2ImgUrl,
    'https://abc-123.trycloudflare.com/sdapi/v1/txt2img',
  );

  // Blocks cloud metadata endpoints
  assert.equal(resolveLocalImageEndpoints('http://169.254.169.254/latest'), null);
  assert.equal(resolveLocalImageEndpoints(''), null);

  assert.equal(
    isAllowedLocalResultImageUrl('/outputs/out.png', 'http://127.0.0.1:1234'),
    true,
  );
  assert.equal(
    isAllowedLocalResultImageUrl('http://127.0.0.1:1234/outputs/out.png', 'http://127.0.0.1:1234'),
    true,
  );
  assert.equal(
    isAllowedLocalResultImageUrl('http://169.254.169.254/secret', 'http://127.0.0.1:1234'),
    false,
  );

  const openAiPayload = buildLocalOpenAiImagePayload({
    prompt: 'Archival documentary street scene',
    aspectRatio: '9:16',
  });
  assert.equal(openAiPayload.model, 'flux1-schnell');
  assert.equal(openAiPayload.size, '768x1344');
  assert.equal(openAiPayload.response_format, 'b64_json');

  const webUiPayload = buildLocalWebUiImagePayload({
    prompt: 'Archival documentary street scene',
    aspectRatio: '16:9',
  });
  assert.equal(webUiPayload.width, 1344);
  assert.equal(webUiPayload.height, 768);
  assert.equal(webUiPayload.steps, 4);

  // Client override prioritizes valid HTTPS tunnel over stale env URL, while blocking loopback/SSRF
  const overrideRes = resolveEffectiveLocalImageApiUrl({
    envUrl: 'https://old-dead.trycloudflare.com',
    clientOverrideUrl: 'https://new-live.trycloudflare.com/v1',
  });
  assert.deepEqual(overrideRes, {
    ok: true,
    url: 'https://new-live.trycloudflare.com',
    source: 'override',
  });

  const blockedLoopbackOverride = resolveEffectiveLocalImageApiUrl({
    envUrl: '',
    clientOverrideUrl: 'http://127.0.0.1:1234',
  });
  assert.equal(blockedLoopbackOverride.ok, false);
  assert.equal(blockedLoopbackOverride.source, 'override');

  const blockedMetaOverride = resolveEffectiveLocalImageApiUrl({
    envUrl: '',
    clientOverrideUrl: 'https://169.254.169.254/latest',
  });
  assert.equal(blockedMetaOverride.ok, false);

  const fallbackLocalEnv = resolveEffectiveLocalImageApiUrl({
    envUrl: 'http://127.0.0.1:1234',
    clientOverrideUrl: '',
  });
  assert.deepEqual(fallbackLocalEnv, {
    ok: true,
    url: 'http://127.0.0.1:1234',
    source: 'env',
  });
});

test('isSafeExternalImageUrl allows public HTTPS endpoints and blocks private/metadata/non-HTTPS URLs', () => {
  assert.equal(isSafeExternalImageUrl('https://fal.media/files/panda/test.jpg'), true);
  assert.equal(isSafeExternalImageUrl('https://sc-maas.oss-cn-shanghai.aliyuncs.com/out.png'), true);
  assert.equal(isSafeExternalImageUrl('http://fal.media/files/insecure.jpg'), false);
  assert.equal(isSafeExternalImageUrl('https://127.0.0.1/secret.png'), false);
  assert.equal(isSafeExternalImageUrl('https://localhost:3000/api/secret'), false);
  assert.equal(isSafeExternalImageUrl('https://169.254.169.254/latest/meta-data/'), false);
  assert.equal(isSafeExternalImageUrl('https://10.0.0.1/internal.png'), false);
  assert.equal(isSafeExternalImageUrl('https://192.168.1.20/a.png'), false);
  assert.equal(isSafeExternalImageUrl('https://172.16.5.1/a.png'), false);
  assert.equal(isSafeExternalImageUrl('https://[::1]/a.png'), false);
  assert.equal(isSafeExternalImageUrl('file:///etc/passwd'), false);

  assert.equal(
    normalizeSiliconFlowBaseUrl('https://api.siliconflow.com/v1/'),
    'https://api.siliconflow.com/v1',
  );
  assert.equal(
    normalizeSiliconFlowBaseUrl('http://127.0.0.1:8080'),
    'https://api.siliconflow.cn/v1',
  );
});

test('extractExternalImageFromPayload parses SiliconFlow, fal.ai, OpenAI, and WebUI response formats', () => {
  const sfUrl = extractExternalImageFromPayload({
    images: [{ url: 'https://cdn.siliconflow.cn/img1.png' }],
  });
  assert.equal(sfUrl?.url, 'https://cdn.siliconflow.cn/img1.png');

  const sfB64 = extractExternalImageFromPayload({
    data: [{ b64_json: 'data:image/jpeg;base64,/9j/4AAQSk==' }],
  });
  assert.equal(sfB64?.base64, '/9j/4AAQSk==');
  assert.equal(sfB64?.mimeType, 'image/jpeg');

  const webUiB64 = extractExternalImageFromPayload({
    images: ['iVBORw0KGgoAAAANSUhEUg=='],
  });
  assert.equal(webUiB64?.base64, 'iVBORw0KGgoAAAANSUhEUg==');
  assert.equal(webUiB64?.mimeType, 'image/png');

  const falRes = extractExternalImageFromPayload({
    images: [{ url: 'https://v3.fal.media/files/out.jpg', content_type: 'image/jpeg' }],
  });
  assert.equal(falRes?.url, 'https://v3.fal.media/files/out.jpg');
  assert.equal(falRes?.mimeType, 'image/jpeg');

  assert.equal(extractExternalImageFromPayload({}), null);
});

test('buildProviderStatusList maps vendor booleans including local without exposing secrets', () => {
  const list = buildProviderStatusList({
    gemini: true,
    siliconflow: true,
    fal: false,
    local: true,
  });
  assert.equal(list.find((p) => p.id === 'gemini')?.configured, true);
  assert.equal(list.find((p) => p.id === 'siliconflow_flux_schnell')?.configured, true);
  assert.equal(list.find((p) => p.id === 'siliconflow_flux_dev')?.configured, true);
  assert.equal(list.find((p) => p.id === 'fal_flux_klein')?.configured, false);
  assert.equal(list.find((p) => p.id === 'fal_flux_schnell')?.configured, false);
  assert.equal(list.find((p) => p.id === 'local_sd')?.configured, true);
  assert.equal(list.find((p) => p.id === 'hybrid_gemini_local')?.configured, true);

  const missingLocal = buildProviderStatusList({
    gemini: true,
    siliconflow: false,
    fal: false,
    local: false,
  });
  assert.equal(missingLocal.find((p) => p.id === 'hybrid_gemini_local')?.configured, false);
});

test('normalizeApiSecretValue strips quotes and Bearer/Key prefixes cleanly', () => {
  assert.equal(normalizeApiSecretValue('  "sk-abc123"  '), 'sk-abc123');
  assert.equal(normalizeApiSecretValue("'Bearer sk-abc123'"), 'sk-abc123');
  assert.equal(normalizeApiSecretValue('Key my-fal-key:secret'), 'my-fal-key:secret');
});

test('formatUpstreamProviderError surfaces SiliconFlow 403 and local tunnel errors clearly', () => {
  const realNameMsg = formatUpstreamProviderError(
    'siliconflow',
    403,
    JSON.stringify({ code: 30001, message: 'Please complete real-name verification first' }),
  );
  assert.match(realNameMsg, /实名认证/);
  assert.match(realNameMsg, /30001/);

  const localTunnelMsg = formatUpstreamProviderError('local', 502, 'Bad gateway');
  assert.match(localTunnelMsg, /start_server\.bat/);

  const redactedMsg = formatUpstreamProviderError(
    'siliconflow',
    401,
    JSON.stringify({ code: 30014, message: 'Invalid token sk-supersecretkey123456' }),
  );
  assert.doesNotMatch(redactedMsg, /sk-supersecretkey123456/);
  assert.match(redactedMsg, /sk-\*\*\*/);
});

