export type ProjectKind = 'mc' | 'sprite' | 'mixed';

/** A Minecraft release mapped to its resource-pack format (pack.mcmeta `pack_format`). */
export interface McVersion {
  id: string;
  packFormat: number;
}

/** Supported target MC versions, newest first. */
export const MC_VERSIONS: McVersion[] = [
  { id: '1.21.11', packFormat: 75 },
  { id: '1.21.9', packFormat: 69 },
  { id: '1.21.8', packFormat: 64 },
  { id: '1.21.6', packFormat: 63 },
  { id: '1.21.5', packFormat: 55 },
  { id: '1.21.4', packFormat: 46 },
  { id: '1.21.2', packFormat: 42 },
  { id: '1.21', packFormat: 34 },
  { id: '1.20.6', packFormat: 32 },
  { id: '1.20.4', packFormat: 22 },
  { id: '1.20.2', packFormat: 18 },
  { id: '1.20', packFormat: 15 },
  { id: '1.19.4', packFormat: 13 },
  { id: '1.19.3', packFormat: 12 },
  { id: '1.19', packFormat: 9 },
  { id: '1.18', packFormat: 8 },
  { id: '1.17', packFormat: 7 },
  { id: '1.16.5', packFormat: 6 },
  { id: '1.15', packFormat: 5 },
];

/** Resolve the pack format for a given MC version string (fallback: latest). */
export function packFormatForVersion(version?: string): number {
  if (version) {
    const found = MC_VERSIONS.find((v) => v.id === version);
    if (found) return found.packFormat;
  }
  return MC_VERSIONS[0].packFormat;
}

export interface Project {
  id: string;
  name: string;
  description: string;
  kind: ProjectKind;
  mcVersion?: string;
  packFormat?: number;
  /** Storage root, set by main when the project is created. */
  dir: string;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectListEntry {
  id: string;
  name: string;
  kind: ProjectKind;
  mcVersion?: string;
  textureCount: number;
  modifiedCount: number;
  updatedAt: number;
  thumbnailDataUrl?: string;
}

export type TextureSource = 'vanilla' | 'user' | 'imported';

/** Identifier for which sibling texture map (if any) the active paint
 * tools operate on. `'diffuse'` means the standard colour/albedo layer. */
export type TextureMapKind = 'diffuse' | 'heightmap' | 'specular';

export interface HistoryEntry {
  /** Diffuse ImageData snapshot before the change (cloned). */
  before: Uint8ClampedArray;
  /** Diffuse ImageData snapshot after the change (cloned). */
  after: Uint8ClampedArray;
  /** Heightmap snapshot before the change (cloned), or null if unchanged. */
  heightmapBefore: Uint8ClampedArray | null;
  /** Heightmap snapshot after the change (cloned), or null if unchanged. */
  heightmapAfter: Uint8ClampedArray | null;
  /** Specular snapshot before the change (cloned), or null if unchanged. */
  specularBefore: Uint8ClampedArray | null;
  /** Specular snapshot after the change (cloned), or null if unchanged. */
  specularAfter: Uint8ClampedArray | null;
  /** Dirty rect in texture pixel coords (same across all maps). */
  rect: { x: number; y: number; w: number; h: number };
  /** Frame index affected (heightmap/specular frame indices mirror diffuse). */
  frameIndex: number;
}

export interface Frame {
  pixels: Uint8ClampedArray; // length = width*height*4
  /** Optional heightmap (same dimensions as pixels). null when not present. */
  heightmap?: Uint8ClampedArray | null;
  /** Optional specular (same dimensions as pixels). null when not present. */
  specular?: Uint8ClampedArray | null;
  tickDuration: number;       // 1 = 50ms in MC
}

export interface AnimationStrip {
  frames: Frame[];
  interpolate: boolean;
  defaultFrameTicks: number;
  /** Optional display sequence (indices into `frames`); mirrors a Minecraft mcmeta `frames` array. */
  frameList?: number[];
  /** Non-square frame dimensions from the source mcmeta (MC animation `width`/`height`). */
  frameWidth?: number;
  frameHeight?: number;
}

export interface Texture {
  id: string;
  source: TextureSource;
  name: string;
  path: string;          // MC-style path, e.g. "block/grass_block_top" or relative sprite path
  width: number;
  height: number;
  base: Uint8ClampedArray;   // vanilla/original snapshot (length = w*h*4)
  current: Uint8ClampedArray;
  animation?: AnimationStrip;
  modified: boolean;
  history: HistoryEntry[];
  redoStack: HistoryEntry[];
  collaborators?: string[];
}

/** The set of CSS color/global tokens a theme can override. */
export interface ThemeTokens {
  'bg-0': string;
  'bg-1': string;
  'bg-2': string;
  'bg-3': string;
  'fg-0': string;
  'fg-1': string;
  'fg-2': string;
  'fg-3': string;
  line: string;
  'line-strong': string;
  accent: string;
  'accent-fg': string;
  'accent-soft': string;
  danger: string;
  warning: string;
  info: string;
}

export type ThemeName =
  | 'dark'
  | 'light'
  | 'galaxy'
  | 'forest'
  | 'aquamarine'
  | 'desert'
  | 'cream'
  | 'midnight'
  | 'ocean'
  | 'sunset'
  | 'solarized'
  | 'mono'
  | 'custom';

export interface AppSettings {
  theme: ThemeName;
  /** Token overrides used when theme === 'custom'. */
  customTokens: ThemeTokens;
  /** Optional background image (data URL) applied app-wide except sidebars. */
  backgroundImage: string | null;
  /** Selected region of the background image as fractions (0..1). null = whole image (cover). */
  backgroundCrop: { x: number; y: number; w: number; h: number } | null;
  activeMode: 'texture';
  activeProjectId: string | null;
  shortcuts: Record<string, string>;
  /** UI language code. Defaults to 'en'. */
  language?: string;
}

/** Persisted animation metadata (mirrors a Minecraft *.mcmeta animation block). */
export interface McAnimationMeta {
  interpolate: boolean;
  /** Ticks per frame when no per-frame list is given. 1 tick = 50ms in MC. */
  defaultFrameTicks: number;
  /** Per-frame tick durations, length = frameCount (the actual strip frame count). */
  frameTime: number[];
  /** Optional display sequence (repeats allowed); mirrors a Minecraft mcmeta `frames` array. */
  frameList?: number[];
  /** Non-square frame dimensions (MC animation `width`/`height`). */
  frameWidth?: number;
  frameHeight?: number;
}

/** Lightweight texture descriptor (no pixel data). */
export interface TextureMetaInfo {
  source: 'vanilla' | 'user' | 'imported';
  path: string;
  name: string;
  width: number;
  height: number;
  frameCount: number;
  frameHeight: number;
  animation?: McAnimationMeta;
  /** Source path of the heightmap sibling (vanilla path, e.g. "block/iron_block_heightmap"). */
  heightmapPath?: string;
  /** Source path of the specular sibling (vanilla path, e.g. "block/iron_block_specular"). */
  specularPath?: string;
}

export interface LoadedTexture {
  textureId: string;
  width: number;
  height: number;
  pixels: Uint8ClampedArray;
  base: Uint8ClampedArray;
  modified: boolean;
  source: 'vanilla' | 'user' | 'imported';
  path: string;
  name: string;
  frameCount: number;
  frameHeight: number;
  animation?: AnimationStrip;
  heightmapFrames?: (Uint8ClampedArray | null)[] | null;
  specularFrames?: (Uint8ClampedArray | null)[] | null;
  heightmapPath?: string;
  specularPath?: string;
}

export interface TextureDetailed extends TextureMetaInfo {
  id: string;
}

/** A texture discovered inside an imported resource-pack zip. */
export interface ImportTexturePreview {
  /** MC-style path, e.g. "block/grass_block_top". */
  path: string;
  name: string;
  width: number;
  frameHeight: number;
  frameCount: number;
  hasAnimation: boolean;
  sizeBytes: number;
  /** True when a texture with the same path already exists in the target project. */
  exists: boolean;
  existingSource?: 'vanilla' | 'user' | 'imported';
}

export type ImportAction = 'import' | 'skip' | 'overwrite' | 'rename';

export type SkyBlend =
  | 'replace'
  | 'alpha'
  | 'add'
  | 'screen'
  | 'multiply'
  | 'overlay'
  | 'subtract'
  | 'dodge'
  | 'burn';

export type SkyWeather = 'clear' | 'rain' | 'thunder';

/** A single Skyboxify-style sky layer (6 face images composed into a 3:2 cube cross-strip). */
export interface SkyLayer {
  enabled: boolean;
  /** Pack-relative PNG path. Auto-filled to assets/minecraft/optifine/sky/world0/skyN.png on export. */
  source: string;
  /**
   * Six per-face images (square PNGs, e.g. 512×512 each). The studio composes
   * them into the 3×2 cube cross-strip Skyboxify expects on export.
   * Order matches Skyboxify/OptiFine: [Down, Up, East, South, West, North]
   * (top row: Down, Up, East — bottom row: South, West, North).
   */
  faces: [SkyFaceImage, SkyFaceImage, SkyFaceImage, SkyFaceImage, SkyFaceImage, SkyFaceImage];
  blend: SkyBlend;
  startFadeIn?: string;
  endFadeIn?: string;
  startFadeOut?: string;
  endFadeOut?: string;
  /** Rotations per in-game day. */
  speed: number;
  daysLoop: number;
  days?: string;
  weather: SkyWeather[];
  biomes?: string;
  heights?: string;
  /** Fade-in duration in seconds when conditions are met. */
  transition: number;
  /** Unit-vector rotation axis. */
  axis: [number, number, number];
  rotate: boolean;
}

/** A single square face image used by a sky layer (Down/Up/East/South/West/North). */
export interface SkyFaceImage {
  dataUrl: string;
}

/** A single 1024x1024 vanilla panorama face (also the loading-screen background). */
export interface LoadingFace {
  dataUrl: string;
}

export interface SkyStudioData {
  version: 1;
  /**
   * When true (default), non-square face uploads are uniformly upscaled to
   * fill the target square and centered-cropped on the overflow (no stretch,
   * no black edges — edge content may be cropped). When false, non-square
   * uploads are letterboxed to fit inside the square (transparent margins).
   */
  cover?: boolean;
  sky: {
    dimension: 'world0';
    layers: SkyLayer[];
  };
  loading: {
    /** panorama_0 (Back) ... panorama_5 (Bottom). Minecraft automatically blurs
     * and darkens these when you join a world, so they serve as both the main
     * menu background and the world-loading-screen background. */
    panorama: [LoadingFace, LoadingFace, LoadingFace, LoadingFace, LoadingFace, LoadingFace];
  };
}

/** A file the studio contributes to the exported resource pack. */
export interface StudioFile {
  /** Minecraft path inside the pack, e.g. assets/minecraft/items/diamond_sword.json */
  path: string;
  /** PNG data URL (mutually exclusive with json). */
  dataUrl?: string;
  /** Pre-serialized JSON file content. */
  json?: string;
}

export interface ImportSelection {
  /** Original path inside the zip. */
  path: string;
  action: ImportAction;
  /** Target path when action === 'rename'. */
  targetPath?: string;
  /** Manual frame height (px) for vertical animation strips. Overrides auto-detect. */
  frameHeight?: number;
  /** Gap (px) between frames in the strip. Used with frameHeight to crop a clean strip. */
  gapHeight?: number;
}

export interface ImportResult {
  imported: number;
  skipped: number;
  /** Ids of newly added/overwritten textures. */
  ids: string[];
}

export interface ExportResult {
  ok: boolean;
  cancelled?: boolean;
  path?: string;
  textureCount: number;
}

/** Options for exporting a single texture as PNG (e.g. overlay the pixel grid). */
export interface PngExportOptions {
  /** Draw a 1px grid overlay on every pixel boundary. */
  withGrid?: boolean;
  /** Grid line color as [r, g, b, a] with a in 0..255. */
  gridColor?: [number, number, number, number];
  /** Upscale factor applied before drawing the grid (nearest-neighbour), so each
   *  original pixel becomes a block and grid lines sit between blocks. */
  gridScale?: number;
}

export interface ImportZipOpenResult {
  cancelled?: boolean;
  sessionId?: string;
  previews?: ImportTexturePreview[];
}

export interface AddTextureResult {
  cancelled?: boolean;
  id?: string;
  name?: string;
  path?: string;
}

export interface CollabHostInfo {
  port: number;
  host: string;
  room: string;
  url: string;
  link: string;
  /** When set, the session uses an external relay server (cross-network) instead
   *  of a locally-hosted one (LAN). The invite link carries this URL. */
  relay?: string;
}

export interface Peer {
  clientId: number;
  name: string;
  color: string;
  cursor: { x: number; y: number; textureId: string } | null;
}

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'downloaded'
  | 'error';

export interface UpdateInfo {
  status: UpdateStatus;
  version?: string;
  percent?: number;
  error?: string;
}

/** Minimal texture payload shared over the collab Y.Doc so peers can create/switch. */
export interface CollabTextureSync {
  id: string;
  source: TextureSource;
  name: string;
  path: string;
  width: number;
  height: number;
  /** Original (reset) pixels of the current frame. */
  base: Uint8Array;
  /** Current pixels of the active frame. */
  current: Uint8Array;
  modified: boolean;
  animated: boolean;
  defaultFrameTicks: number;
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  customTokens: {
    'bg-0': '#0b0d10',
    'bg-1': '#14181d',
    'bg-2': '#1d242c',
    'bg-3': '#262f38',
    'fg-0': '#f5f7fa',
    'fg-1': '#c9d1d9',
    'fg-2': '#7d8590',
    'fg-3': '#4a525c',
    line: '#232a32',
    'line-strong': '#313a44',
    accent: '#6cf0d6',
    'accent-fg': '#0b0d10',
    'accent-soft': 'rgba(108, 240, 214, 0.14)',
    danger: '#ff6b6b',
    warning: '#ffc857',
    info: '#6cb8f0',
  },
  backgroundImage: null,
  backgroundCrop: null,
  activeMode: 'texture',
  activeProjectId: null,
  shortcuts: {},
  language: 'en',
};

export const IPC = {
  settings: {
    get: 'settings:get',
    set: 'settings:set',
  },
  projects: {
    list: 'projects:list',
    create: 'projects:create',
    delete: 'projects:delete',
    open: 'projects:open',
    rename: 'projects:rename',
    setVersion: 'projects:setVersion',
  },
  textures: {
    list: 'textures:list',
    load: 'textures:load',
    save: 'textures:save',
    savePixels: 'textures:savePixels',
    importMap: 'textures:importMap',
    createBlankMap: 'textures:createBlankMap',
    saveFull: 'textures:saveFull',
    readVanillaIndex: 'textures:readVanillaIndex',
    readVanillaPng: 'textures:readVanillaPng',
    addVanilla: 'textures:addVanilla',
    delete: 'textures:delete',
  },
  window: {
    minimize: 'window:minimize',
    maximize: 'window:maximize',
    close: 'window:close',
    isMaximized: 'window:isMaximized',
  },
  theme: {
    set: 'theme:set',
    onSystemThemeChange: 'theme:onSystemThemeChange',
  },
  io: {
    exportZip: 'io:exportZip',
    exportPng: 'io:exportPng',
    exportList: 'io:exportList',
    importZipOpen: 'io:importZipOpen',
    importZipApply: 'io:importZipApply',
    importPng: 'io:importPng',
  },
  collab: {
    start: 'collab:start',
    stop: 'collab:stop',
  },
  update: {
    check: 'update:check',
    install: 'update:install',
    onStatus: 'update:onStatus',
  },
  library: {
    listTextures: 'library:listTextures',
    listPacks: 'library:listPacks',
    uploadTexture: 'library:uploadTexture',
    uploadPack: 'library:uploadPack',
    deleteTexture: 'library:deleteTexture',
    deletePack: 'library:deletePack',
    getModerationLog: 'library:getModerationLog',
    updateTextureTags: 'library:updateTextureTags',
    updatePackTags: 'library:updatePackTags',
    addToProject: 'library:addToProject',
    getMyHandle: 'library:getMyHandle',
    setMyHandle: 'library:setMyHandle',
    getAdmins: 'library:getAdmins',
    addAdmin: 'library:addAdmin',
    removeAdmin: 'library:removeAdmin',
    isAdmin: 'library:isAdmin',
    getTextureDataUrl: 'library:getTextureDataUrl',
  },
  auth: {
    login: 'auth:login',
    logout: 'auth:logout',
    getHandle: 'auth:getHandle',
    startDeviceFlow: 'auth:startDeviceFlow',
    pollDeviceFlow: 'auth:pollDeviceFlow',
  },
  community: {
    list: 'community:list',
    uploadTexture: 'community:uploadTexture',
    uploadPack: 'community:uploadPack',
    deleteTexture: 'community:deleteTexture',
    deletePack: 'community:deletePack',
    getModeration: 'community:getModeration',
    updateTextureTags: 'community:updateTextureTags',
    updatePackTags: 'community:updatePackTags',
    addToProject: 'community:addToProject',
    addPackToProject: 'community:addPackToProject',
    getAdmins: 'community:getAdmins',
    addAdmin: 'community:addAdmin',
    removeAdmin: 'community:removeAdmin',
  },
  studio: {
    get: 'studio:get',
    set: 'studio:set',
    encodePng: 'studio:encodePng',
  },
} as const;
