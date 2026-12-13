import type {
  DocumentaryImageProvider,
  DocumentaryProviderStatus,
  ExportAspectRatio,
} from './types.ts';

export interface DocumentaryProviderMeta {
  id: DocumentaryImageProvider;
  label: string;
  shortLabel: string;
  vendor: 'gemini' | 'siliconflow' | 'fal' | 'local' | 'hybrid';
  modelId: string;
  envVarName:
    | 'GEMINI_API_KEY'
    | 'SILICONFLOW_API_KEY'
    | 'FAL_KEY'
    | 'LOCAL_IMAGE_API_URL'
    | 'GEMINI_API_KEY + LOCAL_IMAGE_API_URL';
  costHint: string;
  desc: string;
}

export const DOCUMENTARY_IMAGE_PROVIDERS: ReadonlyArray<DocumentaryProviderMeta> = [
  {
    id: 'gemini',
    label: 'Gemini 纪实（默认）',
    shortLabel: 'Gemini 纪实',
    vendor: 'gemini',
    modelId: 'gemini-3.1-flash-lite-image',
    envVarName: 'GEMINI_API_KEY',
    costHint: '约 2.5 元 / 10分钟',
    desc: '零额外配置，对中国近现代史与人物细节理解最稳（约 0.24 元/张）',
  },
  {
    id: 'hybrid_gemini_local',
    label: '省钱混搭 · Gemini人物 + 本地空镜',
    shortLabel: '混搭 · Gemini+本地',
    vendor: 'hybrid',
    modelId: 'gemini-3.1-flash-lite-image + flux1-schnell',
    envVarName: 'GEMINI_API_KEY + LOCAL_IMAGE_API_URL',
    costHint: '省 50%～70% · 本机分担空镜',
    desc: '有人物/面孔的镜头自动走 Gemini 保证纪实神态，纯风景/建筑/器物空镜自动走你本机 0 元出图',
  },
  {
    id: 'siliconflow_flux_schnell',
    label: '硅基 · 可图免费',
    shortLabel: '硅基 · 可图',
    vendor: 'siliconflow',
    modelId: 'Kwai-Kolors/Kolors',
    envVarName: 'SILICONFLOW_API_KEY',
    costHint: '免费（0 元 · 限速慢出）',
    desc: '硅基流动免费可图模型（0 元/张，因免费通道有每分钟限速 IPM，系统会自动单线程排队等待）',
  },
  {
    id: 'siliconflow_flux_dev',
    label: '硅基 · Z-Image-Turbo',
    shortLabel: '硅基 · Z-Turbo',
    vendor: 'siliconflow',
    modelId: 'Tongyi-MAI/Z-Image-Turbo',
    envVarName: 'SILICONFLOW_API_KEY',
    costHint: '约 1.0 元 / 10分钟（省钱档）',
    desc: '通义 Z-Image-Turbo（0.10 元/张，8 步写实；配合「省钱」密度 10 分钟约 1.0 元，「密集」档约 2.3 元）',
  },
  {
    id: 'fal_flux_klein',
    label: 'fal.ai · FLUX.2 Klein',
    shortLabel: 'fal · Klein',
    vendor: 'fal',
    modelId: 'fal-ai/flux-2/klein/9b',
    envVarName: 'FAL_KEY',
    costHint: '约 0.50 元 / 10分钟',
    desc: 'fal.ai 轻量新架构 Klein 9B，构图紧凑画质均衡，省 80% 成本（约 0.05 元/张）',
  },
  {
    id: 'fal_flux_schnell',
    label: 'fal.ai · FLUX.1-schnell',
    shortLabel: 'fal · 极速',
    vendor: 'fal',
    modelId: 'fal-ai/flux/schnell',
    envVarName: 'FAL_KEY',
    costHint: '约 0.22 元 / 10分钟',
    desc: 'fal.ai 极速出图接口，稳定低价，省 90% 成本（约 0.02 元/张）',
  },
  {
    id: 'local_sd',
    label: '本地 · FLUX 极速（自建）',
    shortLabel: '本地 · FLUX',
    vendor: 'local',
    modelId: 'flux1-schnell',
    envVarName: 'LOCAL_IMAGE_API_URL',
    costHint: '0 元 / 张（本机算力）',
    desc: '连接你本机 127.0.0.1:1234（或内网穿透地址）OpenAI / WebUI 生图接口，完全零成本',
  },
];

const VALID_PROVIDER_IDS = new Set<DocumentaryImageProvider>(
  DOCUMENTARY_IMAGE_PROVIDERS.map((p) => p.id),
);

export function normalizeDocumentaryImageProvider(raw?: unknown): DocumentaryImageProvider {
  if (typeof raw === 'string' && VALID_PROVIDER_IDS.has(raw as DocumentaryImageProvider)) {
    return raw as DocumentaryImageProvider;
  }
  return 'gemini';
}

export function getDocumentaryProviderMeta(
  id: DocumentaryImageProvider = 'gemini',
): DocumentaryProviderMeta {
  const normalized = normalizeDocumentaryImageProvider(id);
  return (
    DOCUMENTARY_IMAGE_PROVIDERS.find((p) => p.id === normalized) ??
    DOCUMENTARY_IMAGE_PROVIDERS[0]
  );
}

export function buildProviderStatusList(configuredVendors: {
  gemini: boolean;
  siliconflow: boolean;
  fal: boolean;
  local?: boolean;
}): DocumentaryProviderStatus[] {
  return DOCUMENTARY_IMAGE_PROVIDERS.map((meta) => ({
    ...meta,
    configured:
      meta.vendor === 'hybrid'
        ? Boolean(configuredVendors.gemini && configuredVendors.local)
        : Boolean(configuredVendors[meta.vendor]),
  }));
}

export interface OpenSourceImageSize {
  width: number;
  height: number;
  sizeString: string;
}

/**
 * Returns 64px-aligned pixel dimensions for open-source diffusion models (FLUX/Kolors)
 * matching each supported export aspect ratio without distortion.
 */
export function resolveOpenSourceImageSize(
  aspectRatio: ExportAspectRatio = '9:16',
): OpenSourceImageSize {
  switch (aspectRatio) {
    case '9:16':
      return { width: 768, height: 1344, sizeString: '768x1344' };
    case '3:4':
      return { width: 768, height: 1024, sizeString: '768x1024' };
    case '4:3':
      return { width: 1024, height: 768, sizeString: '1024x768' };
    case '1:1':
      return { width: 1024, height: 1024, sizeString: '1024x1024' };
    case '16:9':
    case 'original':
    default:
      return { width: 1344, height: 768, sizeString: '1344x768' };
  }
}

export function buildSiliconFlowImagePayload(params: {
  modelId: string;
  prompt: string;
  aspectRatio: ExportAspectRatio;
}): Record<string, unknown> {
  const dims = resolveOpenSourceImageSize(params.aspectRatio);
  if (/kolors/i.test(params.modelId)) {
    return {
      model: params.modelId,
      prompt: params.prompt,
      image_size: dims.sizeString,
      batch_size: 1,
      num_inference_steps: 20,
      guidance_scale: 7.5,
    };
  }
  if (/z-image-turbo/i.test(params.modelId)) {
    return {
      model: params.modelId,
      prompt: params.prompt,
      image_size: dims.sizeString,
      num_inference_steps: 8,
    };
  }
  const isSchnell = /schnell/i.test(params.modelId);
  return {
    model: params.modelId,
    prompt: params.prompt,
    image_size: dims.sizeString,
    batch_size: 1,
    num_inference_steps: isSchnell ? 4 : 20,
    ...(isSchnell ? {} : { guidance_scale: 3.5 }),
  };
}

export function buildFalImagePayload(params: {
  modelId: string;
  prompt: string;
  aspectRatio: ExportAspectRatio;
}): Record<string, unknown> {
  const dims = resolveOpenSourceImageSize(params.aspectRatio);
  const isSchnell = /schnell/i.test(params.modelId);
  return {
    prompt: params.prompt,
    image_size: {
      width: dims.width,
      height: dims.height,
    },
    num_images: 1,
    output_format: 'jpeg',
    ...(isSchnell ? { num_inference_steps: 4 } : {}),
  };
}

function isPrivateOrLocalHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '::'
  ) {
    return true;
  }

  // IPv4 literal check
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true; // link-local / cloud metadata
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  }

  // IPv6 private/link-local prefixes (fc00::/7, fe80::/10, ::ffff:127/10/169.254/192.168)
  if (
    host.startsWith('fc') ||
    host.startsWith('fd') ||
    host.startsWith('fe8') ||
    host.startsWith('fe9') ||
    host.startsWith('fea') ||
    host.startsWith('feb') ||
    host.startsWith('::ffff:')
  ) {
    return true;
  }

  return false;
}

/**
 * Validates that an image download URL returned by an upstream cloud API is
 * strictly HTTPS and does not target loopback, link-local, metadata, or private networks.
 */
export function isSafeExternalImageUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (isPrivateOrLocalHost(parsed.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

export function normalizeSiliconFlowBaseUrl(raw?: string): string {
  const fallback = 'https://api.siliconflow.cn/v1';
  const trimmed = (raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) return fallback;
  if (!isSafeExternalImageUrl(trimmed)) return fallback;
  return trimmed;
}

export interface LocalImageEndpoints {
  rootUrl: string;
  openaiImagesUrl: string;
  webuiTxt2ImgUrl: string;
  modelsProbeUrl: string;
}

/**
 * Normalizes a local Stable Diffusion / FLUX server URL (supports `http://127.0.0.1:1234`
 * for local desktop use or `https://xxx.trycloudflare.com` for cloud tunnel testing).
 * Allows user-passed `/v1` or `/v1/images/generations` suffixes without failing, while
 * blocking cloud metadata IPs and non-HTTP schemes.
 */
export function resolveLocalImageEndpoints(raw?: string): LocalImageEndpoints | null {
  let cleaned = normalizeApiSecretValue(raw);
  if (!cleaned) return null;
  if (!/^https?:\/\//i.test(cleaned)) {
    cleaned = `http://${cleaned}`;
  }
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (parsed.username || parsed.password) {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (host === '169.254.169.254' || host === 'metadata.google.internal') {
      return null;
    }
    let cleanPath = parsed.pathname.replace(/\/+$/, '');
    cleanPath = cleanPath
      .replace(/\/v1\/images\/generations$/i, '')
      .replace(/\/sdapi\/v1\/txt2img$/i, '')
      .replace(/\/v1$/i, '')
      .replace(/\/+$/, '');
    const rootUrl = `${parsed.origin}${cleanPath}`;
    return {
      rootUrl,
      openaiImagesUrl: `${rootUrl}/v1/images/generations`,
      webuiTxt2ImgUrl: `${rootUrl}/sdapi/v1/txt2img`,
      modelsProbeUrl: `${rootUrl}/v1/models`,
    };
  } catch {
    return null;
  }
}

export interface EffectiveLocalUrlResolution {
  ok: boolean;
  url?: string;
  source: 'override' | 'env' | 'none';
  error?: string;
}

/**
 * Resolves the effective local/tunneled image API root URL.
 * Client-submitted overrides (entered in the browser UI) MUST be strictly public HTTPS URLs
 * (via `isSafeExternalImageUrl`) to prevent SSRF against cloud metadata or internal services,
 * whereas server env (`LOCAL_IMAGE_API_URL`) may point to `http://127.0.0.1:1234` for local installs.
 */
export function resolveEffectiveLocalImageApiUrl(params: {
  envUrl?: string;
  clientOverrideUrl?: string;
}): EffectiveLocalUrlResolution {
  const rawOverride = normalizeApiSecretValue(params.clientOverrideUrl);
  if (rawOverride) {
    const endpoints = resolveLocalImageEndpoints(rawOverride);
    if (!endpoints) {
      return {
        ok: false,
        source: 'override',
        error: '内网穿透地址格式无效，请输入完整的公网 HTTPS 地址（例如 https://xxx.trycloudflare.com）。',
      };
    }
    if (!isSafeExternalImageUrl(endpoints.rootUrl)) {
      return {
        ok: false,
        source: 'override',
        error:
          '网页输入框仅允许填写公网 HTTPS 内网穿透地址（例如 https://xxx.trycloudflare.com）；http://127.0.0.1:1234 仅适用于下载到本地电脑后的 .env 配置。',
      };
    }
    return { ok: true, url: endpoints.rootUrl, source: 'override' };
  }

  const envEndpoints = resolveLocalImageEndpoints(params.envUrl);
  if (envEndpoints) {
    return { ok: true, url: envEndpoints.rootUrl, source: 'env' };
  }

  return {
    ok: false,
    source: 'none',
    error:
      '未配置本地生图地址：请先在本机运行 cloudflared tunnel --url http://127.0.0.1:1234，并将生成的 https://... 地址贴入「内网穿透地址」输入框或 Settings > Secrets 的 LOCAL_IMAGE_API_URL。',
  };
}

export function buildLocalOpenAiImagePayload(params: {
  modelId?: string;
  prompt: string;
  aspectRatio: ExportAspectRatio;
}): Record<string, unknown> {
  const dims = resolveOpenSourceImageSize(params.aspectRatio);
  const model = (params.modelId || '').trim() || 'flux1-schnell';
  return {
    model,
    prompt: params.prompt,
    n: 1,
    size: dims.sizeString,
    response_format: 'b64_json',
  };
}

export function buildLocalWebUiImagePayload(params: {
  prompt: string;
  aspectRatio: ExportAspectRatio;
}): Record<string, unknown> {
  const dims = resolveOpenSourceImageSize(params.aspectRatio);
  return {
    prompt: params.prompt,
    negative_prompt: 'text, watermark, subtitle, logo, signature, deformed',
    width: dims.width,
    height: dims.height,
    steps: 4,
    cfg_scale: 1,
    batch_size: 1,
  };
}

export function isAllowedLocalResultImageUrl(rawUrl: string, rootUrl: string): boolean {
  try {
    const resolved = new URL(rawUrl, `${rootUrl.replace(/\/+$/, '')}/`);
    const base = new URL(rootUrl);
    if (resolved.origin === base.origin) {
      return resolved.protocol === 'http:' || resolved.protocol === 'https:';
    }
    return isSafeExternalImageUrl(resolved.toString());
  } catch {
    return false;
  }
}

export interface ExtractedExternalImage {
  url?: string;
  base64?: string;
  mimeType?: string;
}

function stripBase64DataUri(raw: string): { base64: string; mimeType?: string } {
  const trimmed = raw.trim();
  const match = trimmed.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/i);
  if (match) {
    return { mimeType: match[1].toLowerCase(), base64: match[2].trim() };
  }
  return { base64: trimmed };
}

export function extractExternalImageFromPayload(payload: unknown): ExtractedExternalImage | null {
  if (!payload || typeof payload !== 'object') return null;
  const obj = payload as Record<string, unknown>;

  const tryList = (arr: unknown): ExtractedExternalImage | null => {
    if (!Array.isArray(arr) || arr.length === 0) return null;
    const first = arr[0];
    // WebUI /sdapi/v1/txt2img returns { images: ["base64string..."] }
    if (typeof first === 'string' && first.trim()) {
      const cleaned = stripBase64DataUri(first);
      return { base64: cleaned.base64, mimeType: cleaned.mimeType || 'image/png' };
    }
    if (!first || typeof first !== 'object') return null;
    const rec = first as Record<string, unknown>;
    if (typeof rec.b64_json === 'string' && rec.b64_json.trim()) {
      const cleaned = stripBase64DataUri(rec.b64_json);
      return { base64: cleaned.base64, mimeType: cleaned.mimeType || 'image/png' };
    }
    if (typeof rec.url === 'string' && rec.url.trim()) {
      return {
        url: rec.url.trim(),
        mimeType: typeof rec.content_type === 'string' ? rec.content_type : undefined,
      };
    }
    return null;
  };

  const fromImages = tryList(obj.images);
  if (fromImages) return fromImages;

  const fromData = tryList(obj.data);
  if (fromData) return fromData;

  if (obj.image && typeof obj.image === 'object') {
    const imgRec = obj.image as Record<string, unknown>;
    if (typeof imgRec.url === 'string' && imgRec.url.trim()) {
      return {
        url: imgRec.url.trim(),
        mimeType: typeof imgRec.content_type === 'string' ? imgRec.content_type : undefined,
      };
    }
  }

  return null;
}

/**
 * Strips accidental whitespace, matching surrounding quotes, or leading "Bearer "/"Key "
 * prefixes that users sometimes include when pasting API keys into Secrets.
 */
export function normalizeApiSecretValue(raw?: string): string {
  let val = (raw || '').trim();
  if (
    (val.startsWith('"') && val.endsWith('"')) ||
    (val.startsWith("'") && val.endsWith("'"))
  ) {
    val = val.slice(1, -1).trim();
  }
  val = val.replace(/^(?:bearer|key)\s+/i, '').trim();
  return val;
}

function sanitizeUpstreamSnippet(raw: string): string {
  return raw
    .replace(/sk-[a-zA-Z0-9_-]{8,}/g, 'sk-***')
    .replace(/(?:bearer|key)\s+[a-zA-Z0-9_.:-]{8,}/gi, 'Bearer ***')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 220);
}

function extractUpstreamErrorDetail(rawBody: string): { code?: string; message?: string; isHtml: boolean } {
  const trimmed = (rawBody || '').trim();
  if (!trimmed) return { isHtml: false };
  const isHtml = /^<!doctype html|^<html/i.test(trimmed);
  if (isHtml) {
    return { isHtml: true };
  }
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    const nestedErr =
      parsed.error && typeof parsed.error === 'object'
        ? (parsed.error as Record<string, unknown>)
        : null;
    const rawCode = parsed.code ?? nestedErr?.code;
    const rawMsg =
      parsed.message ??
      parsed.detail ??
      nestedErr?.message ??
      (typeof parsed.error === 'string' ? parsed.error : undefined);
    const code = rawCode !== undefined && rawCode !== null ? String(rawCode).trim() : undefined;
    const message =
      typeof rawMsg === 'string' && rawMsg.trim() ? sanitizeUpstreamSnippet(rawMsg) : undefined;
    return { code, message, isHtml: false };
  } catch {
    return { message: sanitizeUpstreamSnippet(trimmed), isHtml: false };
  }
}

export function formatUpstreamProviderError(
  vendor: 'siliconflow' | 'fal' | 'local',
  status: number,
  rawBody: string,
): string {
  const detail = extractUpstreamErrorDetail(rawBody);
  const detailTag = [detail.code ? `错误码 ${detail.code}` : '', detail.message || '']
    .filter(Boolean)
    .join('：');
  const suffix = detailTag ? `（上游返回：${detailTag}）` : '';

  if (vendor === 'local') {
    if (status === 401 || status === 403) {
      return `本地生图服务鉴权或穿透访问被拒绝（HTTP ${status}），请检查 LOCAL_IMAGE_API_KEY 或隧道访问策略${suffix}。`;
    }
    if (status === 404) {
      return `本地生图接口返回 404，请确认 LOCAL_IMAGE_API_URL 指向根地址（例如 http://127.0.0.1:1234 或 https://xxx.trycloudflare.com）且已开启 /v1/images/generations 或 /sdapi/v1/txt2img${suffix}。`;
    }
    if (status === 502 || status === 503 || status === 504) {
      return `穿透隧道已连接，但本机 F:\\LLM\\stable-diffusion\\start_server.bat 未开启或本地模型推理超时（HTTP ${status}）${suffix}。`;
    }
    return `本地生图服务返回错误（HTTP ${status}）${suffix}`;
  }

  if (vendor === 'siliconflow') {
    const combined = `${detail.code || ''} ${detail.message || ''}`.toLowerCase();
    if (status === 401) {
      return `硅基流动 API Key 无效（HTTP 401），请检查 Settings > Secrets 中的 SILICONFLOW_API_KEY 是否完整且无多余字符${suffix}。`;
    }
    if (status === 402) {
      return `硅基流动账户余额不足（HTTP 402），请充值后重试或切回「Gemini 纪实」引擎${suffix}。`;
    }
    if (status === 403) {
      if (detail.isHtml || /cloudflare|waf|access denied/i.test(combined)) {
        return '硅基流动接口返回 403（网关/区域访问受限），可尝试在 Secrets 中设置 SILICONFLOW_BASE_URL 或暂切回「Gemini 纪实」/ fal.ai 引擎。';
      }
      if (/real[\s-]?name|实名|verify|identity|30001|30011|20033/i.test(combined)) {
        return `硅基流动返回 403：当前账号尚未完成实名认证，或该生图模型要求完成实名后才可调用。请前往硅基流动控制台「个人中心 → 实名认证」完成认证后重试${suffix}。`;
      }
      if (/model disabled|30003/i.test(combined)) {
        return `硅基流动返回 403：该模型当前在硅基流动平台已下线或暂不可用，请切换其他已就绪引擎重试${suffix}。`;
      }
      if (/balance|paid|insufficient|recharge|quota|余额|充值/i.test(combined)) {
        return `硅基流动返回 403：该模型需要可用的付费余额或对应权限，请确认充值已到账并检查硅基流动账户余额状态${suffix}。`;
      }
      return `硅基流动拒绝访问（HTTP 403）：请检查硅基流动账号是否已完成实名认证、模型权限是否开通，或尝试切换「硅基 · 高清」/「Gemini 纪实」引擎${suffix}。`;
    }
    return `硅基流动生图失败（HTTP ${status}）${suffix}`;
  }

  // fal.ai
  if (status === 401) {
    return `fal.ai API Key 无效（HTTP 401），请检查 Settings > Secrets 中的 FAL_KEY${suffix}。`;
  }
  if (status === 402) {
    return `fal.ai 账户余额不足（HTTP 402），请充值后重试或切换其他生图引擎${suffix}。`;
  }
  if (status === 403) {
    return `fal.ai 拒绝访问（HTTP 403），请检查 FAL_KEY 权限或账户计费状态${suffix}。`;
  }
  return `fal.ai 生图失败（HTTP ${status}）${suffix}`;
}

