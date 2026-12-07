export type EditMode = 'muffle' | 'beep' | 'mute' | 'cut' | 'bypass';

export type ExportAspectRatio = 'original' | '9:16' | '16:9' | '3:4' | '4:3' | '1:1';

export type AspectFitMode = 'contain' | 'cover';

export type DocumentaryColorMode = 'bw' | 'color';

export type DocumentaryDensity = 'economy' | 'balanced' | 'detailed';

export interface AudioRegion {
  id: string;
  start: number;
  end: number;
  mode: EditMode;
  label: string;
  /** Blur/muffle strength from 0.1 to 1.0 (maps to lowpass cutoff / tone gain) */
  intensity: number;
  /** Boundary fade duration in milliseconds to avoid clicks */
  fadeMs: number;
  source?: 'manual' | 'ai';
}

export interface TranscriptSegment {
  id: string;
  start: number;
  end: number;
  text: string;
}

export interface VideoProbeInfo {
  fileId: string;
  fileName: string;
  fileSize: number;
  duration: number;
  width: number;
  height: number;
  fps: number;
  videoCodec: string;
  audioCodec: string | null;
  hasVideo?: boolean;
  hasAudio: boolean;
  bitrate: number;
  isDemo?: boolean;
  /** Server-side cached media path for automatic project reload */
  serverPath?: string;
  /** User-facing local file path recorded in saved projects */
  localPath?: string;
}

export type DocumentaryMotionType =
  | 'zoom_in'
  | 'zoom_out'
  | 'pan_right'
  | 'pan_left'
  | 'drift_up';

export interface DocumentarySceneItem {
  id: string;
  index: number;
  start: number;
  end: number;
  narrationSummary: string;
  visualPrompt: string;
  motion: DocumentaryMotionType;
  imageGenerated?: boolean;
}

export interface ExportResult {
  downloadUrl: string;
  fileName: string;
  fileSize: number;
  duration: number;
  isLosslessVideoCopy: boolean;
  summary: string;
  mimeType?: string;
  isAudioOnly?: boolean;
  coverPreviewUrl?: string;
  storyboard?: DocumentarySceneItem[];
}

export interface SplitSegmentInput {
  id: string;
  title: string;
  start: number;
  end: number;
  coverId?: string;
  coverPreviewUrl?: string;
  coverName?: string;
  coverDataUrl?: string;
  coverMimeType?: string;
}

export interface BatchExportItemResult extends ExportResult {
  id: string;
  title: string;
  previewUrl?: string;
  coverPreviewUrl?: string;
}

export interface DocumentaryJobStatusResponse {
  jobId: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  stage: string;
  progressPct: number;
  completedScenes: number;
  totalScenes: number;
  duration: number;
  title: string;
  colorMode?: DocumentaryColorMode;
  density?: DocumentaryDensity;
  storyboard: DocumentarySceneItem[];
  result?: ExportResult & { previewUrl?: string };
  error?: string;
}

