import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';
import type { HistoryEntry, AnimationStrip, Frame, TextureMapKind } from '@shared/types';
import { copyRect, clearRect, pasteRect, transformPixels, type TransformOp } from '../lib/canvas';
import { useClipboard } from './clipboard';
import { setActiveMap, useEditorUi } from './editor';

const HISTORY_LIMIT = 50;

interface ActiveTexture {
  id: string;
  source: 'vanilla' | 'user' | 'imported';
  name: string;
  path: string;
  width: number;
  height: number;
  /** Original single-frame pixels (vanilla or first import). Used by Reset. */
  base: Uint8ClampedArray;
  /** Current frame's pixels (mirrors frames[currentFrameIndex].pixels for fast paint). */
  current: Uint8ClampedArray;
  /** Original frames for animation reset (parallel array to frames, taken at first paint). */
  baseFrames: Frame[];
  animation?: AnimationStrip;
  currentFrameIndex: number;
  /** True when the texture has at least one heightmap frame. */
  hasHeightmap: boolean;
  /** True when the texture has at least one specular frame. */
  hasSpecular: boolean;
  modified: boolean;
  history: HistoryEntry[];
  redoStack: HistoryEntry[];
  /** Current rectangle selection (in pixel coords). null when no selection. */
  selection: { x: number; y: number; w: number; h: number } | null;
  /** Pixels saved at selection creation time so we can move the selection without losing the original. */
  selectionBackup: Uint8ClampedArray | null;
  /** Snapshot of the texture taken at the last successful Save (for "reset to last saved"). */
  savedSnapshot: {
    width: number;
    height: number;
    current: Uint8ClampedArray;
    frames: Frame[] | null;
  } | null;
}

/** Resolve the mutable frame object backing the current view. For animated
 * textures this is `animation.frames[currentFrameIndex]`; for static textures
 * it is `baseFrames[0]` (which also carries static sibling maps). */
function activeFrame(t: ActiveTexture): Frame | null {
  if (t.animation) return t.animation.frames[t.currentFrameIndex] ?? null;
  return t.baseFrames[0] ?? null;
}

/** Read the RGBA buffer of the *currently active map* (diffuse / heightmap /
 * specular) for the current frame. Returns the diffuse `current` buffer when
 * the active map is absent (no map loaded). The active map is read from the
 * editor UI store so it cannot drift from the user's tab selection. */
function readActiveMap(t: ActiveTexture): Uint8ClampedArray {
  const frame = activeFrame(t);
  const map = useEditorUi.getState().activeMap;
  if (map === 'heightmap' && frame?.heightmap) return frame.heightmap;
  if (map === 'specular' && frame?.specular) return frame.specular;
  return t.current;
}

/** Clone the RGBA buffer of the active map for the active frame, or null if
 * the active map is a missing sibling. Diffuse always clones. */
function cloneActiveMap(t: ActiveTexture): Uint8ClampedArray | null {
  const map = useEditorUi.getState().activeMap;
  if (map === 'diffuse') return new Uint8ClampedArray(t.current);
  const frame = activeFrame(t);
  if (map === 'heightmap') return frame?.heightmap ? new Uint8ClampedArray(frame.heightmap) : null;
  if (map === 'specular') return frame?.specular ? new Uint8ClampedArray(frame.specular) : null;
  return null;
}

/** Write `next` back to the *currently active map* on the active frame. Returns
 * true if a write happened (so the caller knows whether to record history). */
function writeActiveMap(t: ActiveTexture, next: Uint8ClampedArray): boolean {
  const frame = activeFrame(t);
  const map = useEditorUi.getState().activeMap;
  if (map === 'diffuse') {
    t.current = new Uint8ClampedArray(next);
    if (frame) frame.pixels = new Uint8ClampedArray(next);
    return true;
  }
  if (map === 'heightmap') {
    if (!frame) return false;
    frame.heightmap = new Uint8ClampedArray(next);
    return true;
  }
  if (map === 'specular') {
    if (!frame) return false;
    frame.specular = new Uint8ClampedArray(next);
    return true;
  }
  return false;
}

/** Build the map-snapshot fields for a HistoryEntry from a snapshot of the
 * active map. Returns partial fields; the rest of the entry is the caller's. */
function entryMapFields(
  _t: ActiveTexture,
  before: Uint8ClampedArray | null,
  after: Uint8ClampedArray | null,
): Pick<HistoryEntry, 'heightmapBefore' | 'heightmapAfter' | 'specularBefore' | 'specularAfter'> {
  const map = useEditorUi.getState().activeMap;
  return {
    heightmapBefore: map === 'heightmap' ? before : null,
    heightmapAfter: map === 'heightmap' ? after : null,
    specularBefore: map === 'specular' ? before : null,
    specularAfter: map === 'specular' ? after : null,
  };
}

/** Apply a HistoryEntry's diffuse/map snapshots to the active frame. Diffuse
 * always restores; map fields restore only if the entry recorded them for the
 * currently active map. */
function applyEntry(t: ActiveTexture, e: HistoryEntry, useAfter: boolean): void {
  const frame = activeFrame(t);
  // Diffuse — always
  const diffuse = useAfter ? e.after : e.before;
  t.current = new Uint8ClampedArray(diffuse);
  if (frame) frame.pixels = new Uint8ClampedArray(diffuse);
  // Active map — if the entry recorded it, restore that map's snapshot too.
  const map = useEditorUi.getState().activeMap;
  if (map === 'heightmap') {
    const snap = useAfter ? e.heightmapAfter : e.heightmapBefore;
    if (snap && frame) frame.heightmap = new Uint8ClampedArray(snap);
  } else if (map === 'specular') {
    const snap = useAfter ? e.specularAfter : e.specularBefore;
    if (snap && frame) frame.specular = new Uint8ClampedArray(snap);
  }
}

/** Public helper for paint entry points: clone the active map's pixels for
 * the current frame. Returns null when a map-mode is selected but the
 * sibling map is not loaded yet — the brush then becomes a no-op so it
 * never accidentally paints the diffuse with the slider value. */
export function getActivePixels(): Uint8ClampedArray | null {
  const t = useProject.getState().texture;
  if (!t) return null;
  if (cloneActiveMap(t) === null) return null;
  return new Uint8ClampedArray(readActiveMap(t));
}

interface SaveState {
  status: 'idle' | 'dirty' | 'saving' | 'saved' | 'error';
  lastSavedAt: number | null;
}

interface ProjectStore {
  projectId: string | null;
  texture: ActiveTexture | null;
  save: SaveState;

  load: (projectId: string, tex: {
    textureId: string;
    source: 'vanilla' | 'user' | 'imported';
    name: string;
    path: string;
    width: number;
    height: number;
    pixels: Uint8ClampedArray;
    base: Uint8ClampedArray;
    modified: boolean;
    animation?: AnimationStrip;
    heightmapFrames?: (Uint8ClampedArray | null)[] | null;
    specularFrames?: (Uint8ClampedArray | null)[] | null;
  }) => void;
  close: () => void;

  /** Apply a single-edit op: snapshots the previous pixels + new pixels + dirty rect into history. */
  applyEdit: (next: Uint8ClampedArray, rect: { x: number; y: number; w: number; h: number }) => void;
  /** Begin a grouped stroke (a press-drag-release). Subsequent applyStrokeEdit calls update pixels without separate history entries. */
  beginStroke: () => void;
  /** Apply a pixel change within an active stroke (updates pixels, no history push). */
  applyStrokeEdit: (next: Uint8ClampedArray, rect: { x: number; y: number; w: number; h: number }) => void;
  /** End a grouped stroke, committing a single history entry for the whole drag. */
  endStroke: () => void;

  undo: () => void;
  redo: () => void;
  reset: () => void;

  setActivePixels: (pixels: Uint8ClampedArray) => void;
  /** Switch which sibling map (diffuse / heightmap / specular) the paint tools paint on. */
  setActiveMap: (map: TextureMapKind) => void;
  /** Resize the active texture in place. Records history. */
  resize: (newPixels: Uint8ClampedArray, newWidth: number, newHeight: number) => void;
  /** Rename the active texture's display name + path. */
  rename: (newName: string) => void;

  /** Convert a static texture into a 1-frame animation. */
  animateStatic: () => void;

  // Animation actions
  addFrame: () => void;
  duplicateFrame: (index: number) => void;
  deleteFrame: (index: number) => void;
  setActiveFrame: (index: number) => void;
  setFrameTickDuration: (index: number, ticks: number) => void;
  moveFrame: (from: number, to: number) => void;
  setInterpolate: (interp: boolean) => void;
  setDefaultFrameTicks: (ticks: number) => void;

  // Selection actions
  setSelection: (rect: { x: number; y: number; w: number; h: number } | null) => void;
  moveSelection: (dx: number, dy: number) => void;
  selectAll: () => void;
  clearSelection: () => void;
  /** Delete the selected region (transparent) and store the deleted pixels in `selectionBackup` for paste. */
  cutSelection: () => void;
  /** Fill the selected region with transparent. */
  deleteSelectionRegion: () => void;
  /** Paste the active clipboard slot at the selection origin. If selection is null, paste at (0,0). */
  pasteAtSelection: () => void;

  /** Replace a sibling texture map (heightmap / specular). Writes
   * `<textureId>_<kind>.png` next to the diffuse PNG and reloads the active
   * texture so the new map becomes selectable in the canvas. */
  importMap: (
    kind: 'heightmap' | 'specular',
    pngBytes: Uint8Array,
  ) => Promise<void>;

  /** Auto-create a missing sibling map seeded from the diffuse PNG, reload,
   * and switch the canvas to it. Used when the user clicks a map tab that
   * does not exist yet. */
  createBlankMap: (kind: 'heightmap' | 'specular') => Promise<void>;

  saveNow: () => Promise<void>;

  /** Revert the texture to the snapshot taken at the last successful Save. */
  resetToSaved: () => void;
  /** Rotate / flip the whole texture (and every animation frame). Records history. */
  transform: (op: import('../lib/canvas').TransformOp) => void;
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;

// Stroke grouping state: a press-drag-release is collapsed into a single history entry.
let strokeBefore: Uint8ClampedArray | null = null;
let strokeRect: { x: number; y: number; w: number; h: number } | null = null;
let strokeFrameIndex = 0;
let strokeActive = false;
let strokeMapBefore: Uint8ClampedArray | null = null;
let strokeActiveMap: TextureMapKind = 'diffuse';

function unionRectLocal(
  a: { x: number; y: number; w: number; h: number } | null,
  b: { x: number; y: number; w: number; h: number },
): { x: number; y: number; w: number; h: number } {
  if (!a) return b;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const x1 = Math.max(a.x + a.w, b.x + b.w);
  const y1 = Math.max(a.y + a.h, b.y + b.h);
  return { x, y, w: x1 - x, h: y1 - y };
}

export const useProject = create<ProjectStore>()(
  immer((set, get) => ({
    projectId: null,
    texture: null,
    save: { status: 'idle', lastSavedAt: null },

    load: (projectId, tex) => {
      const animation: AnimationStrip | undefined = tex.animation;
      const defaultTicks = animation?.defaultFrameTicks ?? 2;
      const startFrame = animation && animation.frames.length > 0 ? animation.frames[0] : null;
      const current = startFrame ? new Uint8ClampedArray(startFrame.pixels) : new Uint8ClampedArray(tex.pixels);

      // Build per-frame map snapshots from the IPC payload (heightmapFrames
      // and specularFrames are parallel to the diffuse frames; null entries mean
      // "no map for this frame"). Static textures fall back to a 1-frame array.
      const hMaps = tex.heightmapFrames ?? null;
      const sMaps = tex.specularFrames ?? null;
      const hasHeightmap = !!(hMaps && hMaps.some((m) => !!m));
      const hasSpecular = !!(sMaps && sMaps.some((m) => !!m));

      function buildBaseFrames(): Frame[] {
        if (animation) {
          return animation.frames.map((f, i) => ({
            pixels: new Uint8ClampedArray(f.pixels),
            tickDuration: f.tickDuration,
            ...(f.heightmap ? { heightmap: new Uint8ClampedArray(f.heightmap) } : {}),
            ...(hMaps && hMaps[i] && !f.heightmap ? { heightmap: new Uint8ClampedArray(hMaps[i]!) } : {}),
            ...(f.specular ? { specular: new Uint8ClampedArray(f.specular) } : {}),
            ...(sMaps && sMaps[i] && !f.specular ? { specular: new Uint8ClampedArray(sMaps[i]!) } : {}),
          }));
        }
        // Static texture: a single base frame carrying diffuse + maps so the
        // active-map helpers work without an animation strip.
        return [{
          pixels: new Uint8ClampedArray(tex.base),
          tickDuration: defaultTicks,
          ...(hMaps && hMaps[0] ? { heightmap: new Uint8ClampedArray(hMaps[0]!) } : {}),
          ...(sMaps && sMaps[0] ? { specular: new Uint8ClampedArray(sMaps[0]!) } : {}),
        }];
      }

      const t: ActiveTexture = {
        id: tex.textureId,
        source: tex.source,
        name: tex.name,
        path: tex.path,
        width: tex.width,
        height: tex.height,
        base: new Uint8ClampedArray(tex.base),
        current,
        baseFrames: buildBaseFrames(),
        animation: animation
          ? {
              ...animation,
              // Merge map frames into each Frame entry so animation.frames[i]
              // already carries the maps for the canvas viewport / paint ops.
              frames: animation.frames.map((f, i) => ({
                pixels: f.pixels,
                tickDuration: f.tickDuration,
                ...(hMaps && hMaps[i] ? { heightmap: new Uint8ClampedArray(hMaps[i]!) } : {}),
                ...(sMaps && sMaps[i] ? { specular: new Uint8ClampedArray(sMaps[i]!) } : {}),
              })),
              ...(tex.animation?.frameList ? { frameList: tex.animation.frameList } : {}),
              ...(typeof tex.animation?.frameWidth === 'number' && tex.animation?.frameWidth > 0
                ? { frameWidth: tex.animation.frameWidth }
                : {}),
              ...(typeof tex.animation?.frameHeight === 'number' && tex.animation?.frameHeight > 0
                ? { frameHeight: tex.animation.frameHeight }
                : {}),
            }
          : undefined,
        currentFrameIndex: 0,
        hasHeightmap,
        hasSpecular,
        modified: tex.modified,
        history: [],
        redoStack: [],
        selection: null,
        selectionBackup: null,
        savedSnapshot: null,
      };
      set((s) => {
        s.projectId = projectId;
        s.texture = t;
        s.save = { status: 'idle', lastSavedAt: null };
      });
    },

    close: () => {
      if (saveTimer) clearTimeout(saveTimer);
      set((s) => {
        s.projectId = null;
        s.texture = null;
        s.save = { status: 'idle', lastSavedAt: null };
      });
    },

    importMap: async (kind, pngBytes) => {
      const { projectId, texture } = get();
      if (!projectId || !texture) return;
      const texId = texture.id;
      const loaded = await window.api.textures.importMap(projectId, texId, kind, pngBytes);
      // Re-init the active texture from the loaded payload so the new map
      // is visible without an extra reload.
      get().load(projectId, {
        textureId: loaded.textureId,
        source: loaded.source,
        name: loaded.name,
        path: loaded.path,
        width: loaded.width,
        height: loaded.height,
        pixels: loaded.pixels,
        base: loaded.base,
        modified: loaded.modified,
        animation: loaded.animation,
        heightmapFrames: loaded.heightmapFrames,
        specularFrames: loaded.specularFrames,
      });
      // Auto-switch to the freshly imported map so the user immediately sees it.
      setActiveMap(kind);
    },

    createBlankMap: async (kind) => {
      const { projectId, texture } = get();
      if (!projectId || !texture) return;
      const texId = texture.id;
      const loaded = await window.api.textures.createBlankMap(projectId, texId, kind);
      if (!loaded) return;
      get().load(projectId, {
        textureId: loaded.textureId,
        source: loaded.source,
        name: loaded.name,
        path: loaded.path,
        width: loaded.width,
        height: loaded.height,
        pixels: loaded.pixels,
        base: loaded.base,
        modified: loaded.modified,
        animation: loaded.animation,
        heightmapFrames: loaded.heightmapFrames,
        specularFrames: loaded.specularFrames,
      });
      setActiveMap(kind);
    },

    applyEdit: (next, rect) => {
      const t = get().texture;
      if (!t) return;
      const beforeDiffuse = new Uint8ClampedArray(t.current);
      const mapBefore = cloneActiveMap(t);
      const entry: HistoryEntry = {
        before: beforeDiffuse,
        after: new Uint8ClampedArray(next),
        ...entryMapFields(t, mapBefore, mapBefore === null ? null : new Uint8ClampedArray(next)),
        rect,
        frameIndex: t.currentFrameIndex,
      };
      set((s) => {
        if (!s.texture) return;
        s.texture.history.push(entry);
        if (s.texture.history.length > HISTORY_LIMIT) s.texture.history.shift();
        s.texture.redoStack.length = 0;
        // Write into the active map on the active frame.
        writeActiveMap(s.texture, next);
        s.texture.modified = true;
        s.save = { status: 'dirty', lastSavedAt: s.save.lastSavedAt };
      });
      scheduleSave(get);
    },

    beginStroke: () => {
      const t = get().texture;
      if (!t) return;
      strokeActive = true;
      strokeBefore = new Uint8ClampedArray(t.current);
      strokeMapBefore = cloneActiveMap(t);
      strokeRect = null;
      strokeFrameIndex = t.currentFrameIndex;
      strokeActiveMap = useEditorUi.getState().activeMap;
      set((s) => {
        if (s.texture) s.texture.redoStack.length = 0;
      });
    },

    applyStrokeEdit: (next, rect) => {
      const t = get().texture;
      if (!t) return;
      set((s) => {
        if (!s.texture) return;
        writeActiveMap(s.texture, next);
        s.texture.modified = true;
        s.save = { status: 'dirty', lastSavedAt: s.save.lastSavedAt };
      });
      strokeRect = unionRectLocal(strokeRect, rect);
      scheduleSave(get);
    },

    endStroke: () => {
      const t = get().texture;
      if (!t) return;
      if (!strokeActive || !strokeBefore) {
        strokeActive = false;
        strokeBefore = null;
        strokeMapBefore = null;
        strokeRect = null;
        strokeActiveMap = 'diffuse';
        return;
      }
      const before = strokeBefore;
      const after = new Uint8ClampedArray(t.current);
      const isNoop = pixelsEqual(before, after);
      const mapBeforeSnap = strokeMapBefore;
      const mapAfterSnap = mapBeforeSnap === null ? null : new Uint8ClampedArray(t.current);
      const entry: HistoryEntry = {
        before,
        after,
        ...entryMapFields(
          { ...t, activeMap: strokeActiveMap } as ActiveTexture,
          mapBeforeSnap,
          mapAfterSnap,
        ),
        rect: strokeRect ?? { x: 0, y: 0, w: t.width, h: t.height },
        frameIndex: strokeFrameIndex,
      };
      set((s) => {
        if (!s.texture) return;
        if (!isNoop) {
          s.texture.history.push(entry);
          if (s.texture.history.length > HISTORY_LIMIT) s.texture.history.shift();
        }
        s.texture.redoStack.length = 0;
      });
      strokeActive = false;
      strokeBefore = null;
      strokeMapBefore = null;
      strokeRect = null;
      strokeActiveMap = 'diffuse';
      scheduleSave(get);
    },

    undo: () => {
      const t = get().texture;
      if (!t || t.history.length === 0) return;
      set((s) => {
        if (!s.texture) return;
        const last = s.texture.history.pop()!;
        s.texture.redoStack.push(last);
        // Switch to the frame the entry was on, in case user edited another frame mid-undo
        if (s.texture.animation && last.frameIndex !== s.texture.currentFrameIndex) {
          s.texture.currentFrameIndex = last.frameIndex;
        }
        applyEntry(s.texture, last, /* useAfter */ false);
        s.texture.modified = s.texture.history.length > 0 || !framesMatchBase(s.texture);
        s.save = { status: 'dirty', lastSavedAt: s.save.lastSavedAt };
      });
      scheduleSave(get);
    },

    redo: () => {
      const t = get().texture;
      if (!t || t.redoStack.length === 0) return;
      set((s) => {
        if (!s.texture) return;
        const next = s.texture.redoStack.pop()!;
        s.texture.history.push(next);
        if (s.texture.animation && next.frameIndex !== s.texture.currentFrameIndex) {
          s.texture.currentFrameIndex = next.frameIndex;
        }
        applyEntry(s.texture, next, /* useAfter */ true);
        s.texture.modified = !framesMatchBase(s.texture);
        s.save = { status: 'dirty', lastSavedAt: s.save.lastSavedAt };
      });
      scheduleSave(get);
    },

    reset: () => {
      const t = get().texture;
      if (!t) return;
      const fresh = new Uint8ClampedArray(t.base);
      const before = new Uint8ClampedArray(t.current);
      const entry: HistoryEntry = {
        before,
        after: new Uint8ClampedArray(fresh),
        ...entryMapFields(t, cloneActiveMap(t), null),
        rect: { x: 0, y: 0, w: t.width, h: t.height },
        frameIndex: t.currentFrameIndex,
      };
      set((s) => {
        if (!s.texture) return;
        s.texture.history.push(entry);
        if (s.texture.history.length > HISTORY_LIMIT) s.texture.history.shift();
        s.texture.redoStack.length = 0;
        // Reset all frames back to their original (diffuse + any maps).
        if (s.texture.animation && s.texture.baseFrames.length > 0) {
          for (let i = 0; i < s.texture.animation.frames.length; i++) {
            const bf = s.texture.baseFrames[i];
            s.texture.animation.frames[i].pixels = new Uint8ClampedArray(
              bf ? bf.pixels : s.texture.base,
            );
            if (bf?.heightmap) s.texture.animation.frames[i].heightmap = new Uint8ClampedArray(bf.heightmap);
            if (bf?.specular) s.texture.animation.frames[i].specular = new Uint8ClampedArray(bf.specular);
          }
        }
        s.texture.current = fresh;
        // Re-sync `current` to the active frame so the canvas and the frames
        // panel stay consistent (otherwise `current` is stuck on frame 0).
        s.texture.current = new Uint8ClampedArray(
          s.texture.animation?.frames[s.texture.currentFrameIndex]?.pixels ?? fresh,
        );
        s.texture.modified = false;
        s.save = { status: 'dirty', lastSavedAt: s.save.lastSavedAt };
      });
      scheduleSave(get);
    },

    setActivePixels: (pixels) => {
      set((s) => {
        if (!s.texture) return;
        s.texture.current = new Uint8ClampedArray(pixels);
        if (s.texture.animation) {
          s.texture.animation.frames[s.texture.currentFrameIndex].pixels = new Uint8ClampedArray(pixels);
        }
      });
    },

    setActiveMap: (map) => {
      set((s) => {
        if (!s.texture) return;
        // Validate the choice: if the requested map isn't present on the active
        // frame, fall back to diffuse. This avoids the canvas going blank when
        // the user clicks a map tab on a texture without that map.
        const frame = s.texture.animation?.frames[s.texture.currentFrameIndex];
        if (map === 'heightmap' && !frame?.heightmap) map = 'diffuse';
        if (map === 'specular' && !frame?.specular) map = 'diffuse';
        // activeMap is now driven by the editor UI store; the project store
        // only holds the texture buffers. Nothing else to do here.
      });
    },

    resize: (newPixels, newWidth, newHeight) => {
      const t = get().texture;
      if (!t) return;
      const before = new Uint8ClampedArray(t.current);
      // Snapshot active map before resize (so undo restores it).
      const mapBefore = cloneActiveMap(t);
      const entry: HistoryEntry = {
        before,
        after: new Uint8ClampedArray(newPixels),
        ...entryMapFields(t, mapBefore, null),
        rect: { x: 0, y: 0, w: t.width, h: t.height },
        frameIndex: t.currentFrameIndex,
      };
      set((s) => {
        if (!s.texture) return;
        s.texture.history.push(entry);
        if (s.texture.history.length > HISTORY_LIMIT) s.texture.history.shift();
        s.texture.redoStack.length = 0;
        s.texture.current = new Uint8ClampedArray(newPixels);
        s.texture.width = newWidth;
        s.texture.height = newHeight;
        if (s.texture.animation) {
          // Resize every frame (diffuse + maps) using nearest-neighbor.
          const oldW = t.width;
          const oldH = t.height;
          function nearestResize(src: Uint8ClampedArray): Uint8ClampedArray {
            const out = new Uint8ClampedArray(newWidth * newHeight * 4);
            for (let y = 0; y < newHeight; y++) {
              const sy = Math.min(src.length / (oldW * 4) - 1, Math.floor((y * oldH) / newHeight));
              for (let x = 0; x < newWidth; x++) {
                const sx = Math.min(oldW - 1, Math.floor((x * oldW) / newWidth));
                const si = (sy * oldW + sx) * 4;
                const di = (y * newWidth + x) * 4;
                out[di] = src[si];
                out[di + 1] = src[si + 1];
                out[di + 2] = src[si + 2];
                out[di + 3] = src[si + 3];
              }
            }
            return out;
          }
          for (const f of s.texture.animation.frames) {
            f.pixels = nearestResize(f.pixels);
            if (f.heightmap) f.heightmap = nearestResize(f.heightmap);
            if (f.specular) f.specular = nearestResize(f.specular);
          }
        }
        s.texture.modified = true;
        s.save = { status: 'dirty', lastSavedAt: s.save.lastSavedAt };
      });
      scheduleSave(get);
    },

    rename: (newName) => {
      const trimmed = newName.trim();
      if (!trimmed) return;
      set((s) => {
        if (!s.texture) return;
        s.texture.name = trimmed;
        if (s.texture.path.startsWith('untitled_')) {
          s.texture.path = trimmed;
        }
        s.texture.modified = true;
        s.save = { status: 'dirty', lastSavedAt: s.save.lastSavedAt };
      });
      scheduleSave(get);
    },

    animateStatic: () => {
      const t = get().texture;
      if (!t) return;
      const defaultTicks = t.animation?.defaultFrameTicks ?? 2;
      set((s) => {
        if (!s.texture) return;
        // Snapshot current pixels as the first frame (or sole frame if not animated yet)
        const firstFramePixels = new Uint8ClampedArray(s.texture.current);
        s.texture.animation = {
          frames: [{ pixels: firstFramePixels, tickDuration: defaultTicks }],
          interpolate: false,
          defaultFrameTicks: defaultTicks,
        };
        s.texture.baseFrames = [{ pixels: new Uint8ClampedArray(s.texture.base), tickDuration: defaultTicks }];
        s.texture.currentFrameIndex = 0;
        s.texture.modified = true;
        s.save = { status: 'dirty', lastSavedAt: s.save.lastSavedAt };
      });
      scheduleSave(get);
    },

    addFrame: () => {
      const t = get().texture;
      if (!t) return;
      const defaultTicks = t.animation?.defaultFrameTicks ?? 2;
      set((s) => {
        if (!s.texture) return;
        // Frame pixels default to transparent (revealing what's behind in MC)
        const newFrame: Frame = {
          pixels: new Uint8ClampedArray(s.texture.width * s.texture.height * 4),
          tickDuration: defaultTicks,
        };
        if (!s.texture.animation) {
          // Wrap current into a single-frame animation
          const firstFrame: Frame = {
            pixels: new Uint8ClampedArray(s.texture.current),
            tickDuration: defaultTicks,
          };
          s.texture.animation = {
            frames: [firstFrame, newFrame],
            interpolate: false,
            defaultFrameTicks: defaultTicks,
          };
          s.texture.baseFrames = [firstFrame, newFrame].map((f) => ({
            pixels: new Uint8ClampedArray(f.pixels),
            tickDuration: f.tickDuration,
          }));
        } else {
          s.texture.animation.frames.push(newFrame);
          s.texture.baseFrames.push({
            pixels: new Uint8ClampedArray(newFrame.pixels),
            tickDuration: defaultTicks,
          });
        }
        s.texture.currentFrameIndex = s.texture.animation.frames.length - 1;
        s.texture.current = new Uint8ClampedArray(s.texture.animation.frames[s.texture.currentFrameIndex].pixels);
        s.texture.modified = true;
        s.save = { status: 'dirty', lastSavedAt: s.save.lastSavedAt };
      });
      scheduleSave(get);
    },

    duplicateFrame: (index) => {
      const t = get().texture;
      if (!t || !t.animation) return;
      set((s) => {
        if (!s.texture || !s.texture.animation) return;
        const src = s.texture.animation.frames[index];
        if (!src) return;
        const copy: Frame = {
          pixels: new Uint8ClampedArray(src.pixels),
          tickDuration: src.tickDuration,
        };
        s.texture.animation.frames.splice(index + 1, 0, copy);
        s.texture.baseFrames.splice(index + 1, 0, {
          pixels: new Uint8ClampedArray(copy.pixels),
          tickDuration: copy.tickDuration,
        });
        s.texture.currentFrameIndex = index + 1;
        s.texture.current = new Uint8ClampedArray(copy.pixels);
        s.texture.modified = true;
        s.save = { status: 'dirty', lastSavedAt: s.save.lastSavedAt };
      });
      scheduleSave(get);
    },

    deleteFrame: (index) => {
      const t = get().texture;
      if (!t || !t.animation) return;
      set((s) => {
        if (!s.texture || !s.texture.animation) return;
        if (s.texture.animation.frames.length <= 1) return; // keep at least one frame
        s.texture.animation.frames.splice(index, 1);
        if (s.texture.baseFrames.length > index) s.texture.baseFrames.splice(index, 1);
        const next = Math.max(0, Math.min(index, s.texture.animation.frames.length - 1));
        s.texture.currentFrameIndex = next;
        s.texture.current = new Uint8ClampedArray(s.texture.animation.frames[next].pixels);
        s.texture.modified = true;
        s.save = { status: 'dirty', lastSavedAt: s.save.lastSavedAt };
      });
      scheduleSave(get);
    },

    setActiveFrame: (index) => {
      const t = get().texture;
      if (!t || !t.animation) return;
      set((s) => {
        if (!s.texture || !s.texture.animation) return;
        const idx = Math.max(0, Math.min(index, s.texture.animation.frames.length - 1));
        s.texture.currentFrameIndex = idx;
        s.texture.current = new Uint8ClampedArray(s.texture.animation.frames[idx].pixels);
      });
    },

    setFrameTickDuration: (index, ticks) => {
      const t = get().texture;
      if (!t || !t.animation) return;
      set((s) => {
        if (!s.texture || !s.texture.animation) return;
        const f = s.texture.animation.frames[index];
        if (!f) return;
        f.tickDuration = Math.max(1, Math.min(1000, Math.round(ticks)));
      });
      scheduleSave(get);
    },

    moveFrame: (from, to) => {
      const t = get().texture;
      if (!t || !t.animation) return;
      const n = t.animation.frames.length;
      if (from < 0 || from >= n || to < 0 || to >= n || from === to) return;
      set((s) => {
        if (!s.texture || !s.texture.animation) return;
        const frames = s.texture.animation.frames;
        const base = s.texture.baseFrames;
        const [moved] = frames.splice(from, 1);
        frames.splice(to, 0, moved);
        // Keep the base (reset) frames in lock-step so Reset still lines up.
        if (base.length === frames.length - 1 || base.length >= 1) {
          if (from < base.length) {
            const [bmoved] = base.splice(from, 1);
            base.splice(Math.min(to, base.length), 0, bmoved);
          }
        }
        // Track the currently active frame so it stays selected after the move.
        if (s.texture.currentFrameIndex === from) {
          s.texture.currentFrameIndex = to;
        } else if (from < s.texture.currentFrameIndex && to >= s.texture.currentFrameIndex) {
          s.texture.currentFrameIndex -= 1;
        } else if (from > s.texture.currentFrameIndex && to <= s.texture.currentFrameIndex) {
          s.texture.currentFrameIndex += 1;
        }
        s.texture.currentFrameIndex = Math.max(
          0,
          Math.min(s.texture.currentFrameIndex, frames.length - 1),
        );
        s.texture.current = new Uint8ClampedArray(
          frames[s.texture.currentFrameIndex].pixels,
        );
        s.texture.modified = true;
        s.save = { status: 'dirty', lastSavedAt: s.save.lastSavedAt };
      });
      scheduleSave(get);
    },

    setInterpolate: (interp) => {
      set((s) => {
        if (!s.texture || !s.texture.animation) return;
        s.texture.animation.interpolate = interp;
      });
      scheduleSave(get);
    },

    setDefaultFrameTicks: (ticks) => {
      set((s) => {
        if (!s.texture || !s.texture.animation) return;
        s.texture.animation.defaultFrameTicks = Math.max(1, Math.min(1000, Math.round(ticks)));
      });
      scheduleSave(get);
    },

    // ===== Selection actions =====

    setSelection: (rect) => {
      set((s) => {
        if (!s.texture) return;
        if (!rect) {
          s.texture.selection = null;
          s.texture.selectionBackup = null;
          return;
        }
        // Clamp to canvas
        const x = Math.max(0, Math.min(rect.x, s.texture.width - 1));
        const y = Math.max(0, Math.min(rect.y, s.texture.height - 1));
        const w = Math.max(1, Math.min(rect.w, s.texture.width - x));
        const h = Math.max(1, Math.min(rect.h, s.texture.height - y));
        s.texture.selection = { x, y, w, h };
        // Capture a fresh backup of the active map's pixels inside the
        // selection so move/transform is non-destructive.
        s.texture.selectionBackup = copyRect(
          readActiveMap(s.texture),
          s.texture.width,
          x,
          y,
          w,
          h,
        );
      });
    },

    moveSelection: (dx, dy) => {
      const t = get().texture;
      if (!t || !t.selection) return;
      const x = Math.max(0, Math.min(t.selection.x + dx, t.width - t.selection.w));
      const y = Math.max(0, Math.min(t.selection.y + dy, t.height - t.selection.h));
      set((s) => {
        if (!s.texture || !s.texture.selection) return;
        s.texture.selection = { ...s.texture.selection, x, y };
      });
    },

    selectAll: () => {
      set((s) => {
        if (!s.texture) return;
        const w = s.texture.width;
        const h = s.texture.height;
        s.texture.selection = { x: 0, y: 0, w, h };
        s.texture.selectionBackup = new Uint8ClampedArray(readActiveMap(s.texture));
      });
    },

    clearSelection: () => {
      set((s) => {
        if (!s.texture) return;
        s.texture.selection = null;
        s.texture.selectionBackup = null;
      });
    },

    cutSelection: () => {
      const t = get().texture;
      if (!t || !t.selection) return;
      const sel = t.selection;
      // Save selection pixels to clipboard, then clear the region.
      const src = readActiveMap(t);
      const pixels = new Uint8ClampedArray(src);
      const clip = copyRect(src, t.width, sel.x, sel.y, sel.w, sel.h);
      const rect = clearRect(pixels, t.width, sel.x, sel.y, sel.w, sel.h);
      get().applyEdit(pixels, rect);
      // Mirror to the active frame too (applyEdit already handles this, but clip stays around)
      useClipboard.getState().add({ pixels: clip, width: sel.w, height: sel.h });
      set((s) => {
        if (!s.texture || !s.texture.selection) return;
        s.texture.selection = null;
        s.texture.selectionBackup = null;
      });
    },

    deleteSelectionRegion: () => {
      const t = get().texture;
      if (!t || !t.selection) return;
      const pixels = new Uint8ClampedArray(readActiveMap(t));
      const rect = clearRect(pixels, t.width, t.selection.x, t.selection.y, t.selection.w, t.selection.h);
      get().applyEdit(pixels, rect);
      set((s) => {
        if (!s.texture) return;
        s.texture.selection = null;
        s.texture.selectionBackup = null;
      });
    },

    pasteAtSelection: () => {
      const t = get().texture;
      if (!t) return;
      const active = useClipboard.getState().activeIndex;
      const clip = useClipboard.getState().slots[active];
      if (!clip) return;
      const dx = t.selection ? t.selection.x : 0;
      const dy = t.selection ? t.selection.y : 0;
      const pixels = new Uint8ClampedArray(readActiveMap(t));
      const rect = pasteRect(pixels, t.width, t.height, clip.pixels, clip.width, clip.height, dx, dy);
      if (rect) get().applyEdit(pixels, rect);
    },

    resetToSaved: () => {
      const t = get().texture;
      if (!t || !t.savedSnapshot) return;
      const snap = t.savedSnapshot;
      const before = new Uint8ClampedArray(t.current);
      const after = new Uint8ClampedArray(snap.current);
      const mapBefore = cloneActiveMap(t);
      // Snapshot maps from the saved state if they're present so we can
      // restore the right map when undoing/redoing this reset.
      const savedMapSnap = snap.frames && snap.frames[t.currentFrameIndex];
      const mapAfter = savedMapSnap
        ? (useEditorUi.getState().activeMap === 'heightmap' && savedMapSnap.heightmap
            ? new Uint8ClampedArray(savedMapSnap.heightmap)
            : useEditorUi.getState().activeMap === 'specular' && savedMapSnap.specular
              ? new Uint8ClampedArray(savedMapSnap.specular)
              : null)
        : null;
      const entry: HistoryEntry = {
        before,
        after,
        ...entryMapFields(t, mapBefore, mapAfter),
        rect: { x: 0, y: 0, w: t.width, h: t.height },
        frameIndex: t.currentFrameIndex,
      };
      set((s) => {
        if (!s.texture || !s.texture.savedSnapshot) return;
        const sn = s.texture.savedSnapshot;
        s.texture.history.push(entry);
        if (s.texture.history.length > HISTORY_LIMIT) s.texture.history.shift();
        s.texture.redoStack.length = 0;
        s.texture.width = sn.width;
        s.texture.height = sn.height;
        s.texture.current = new Uint8ClampedArray(sn.current);
        if (sn.frames && s.texture.animation && s.texture.animation.frames.length === sn.frames.length) {
          for (let i = 0; i < sn.frames.length; i++) {
            s.texture.animation.frames[i].pixels = new Uint8ClampedArray(sn.frames[i].pixels);
          }
          if (s.texture.currentFrameIndex >= s.texture.animation.frames.length) {
            s.texture.currentFrameIndex = s.texture.animation.frames.length - 1;
          }
          s.texture.current = new Uint8ClampedArray(
            s.texture.animation.frames[s.texture.currentFrameIndex].pixels,
          );
        }
        s.texture.modified = !framesMatchBase(s.texture);
        s.save = { status: 'dirty', lastSavedAt: s.save.lastSavedAt };
      });
      scheduleSave(get);
    },

    transform: (op) => {
      const t = get().texture;
      if (!t) return;
      const w = t.width;
      const h = t.height;
      const frames = t.animation ? t.animation.frames : [{ pixels: t.current, tickDuration: 0 }];
      const n = frames.length;
      const frameH = n > 1 ? Math.floor(h / n) : h;
      const transformed = frames.map((f) => transformPixels(f.pixels, w, frameH, op));
      // Also transform any sibling maps (heightmap / specular) present on each
      // frame so they rotate / flip together with the diffuse layer.
      const transformedH = frames.map((f) =>
        f.heightmap ? transformPixels(f.heightmap, w, frameH, op).pixels : null,
      );
      const transformedS = frames.map((f) =>
        f.specular ? transformPixels(f.specular, w, frameH, op).pixels : null,
      );
      let newW: number;
      let newH: number;
      if (op === 'rotate-cw' || op === 'rotate-ccw') {
        newW = frameH;
        newH = w * n;
      } else {
        newW = w;
        newH = h;
      }
      const strip = new Uint8ClampedArray(newW * newH * 4);
      let off = 0;
      for (const tf of transformed) {
        strip.set(tf.pixels, off);
        off += tf.pixels.length;
      }
      function composeStrip(
        maps: (Uint8ClampedArray | null)[],
      ): Uint8ClampedArray | null {
        const present = maps.some((m) => m !== null);
        if (!present) return null;
        const out = new Uint8ClampedArray(newW * newH * 4);
        let o = 0;
        for (const m of maps) {
          if (m) out.set(m, o);
          o += frameH * newW * 4;
        }
        return out;
      }
      const newHeightmap = composeStrip(transformedH);
      const newSpecular = composeStrip(transformedS);
      const before = new Uint8ClampedArray(t.current);
      const mapBefore = cloneActiveMap(t);
      const entry: HistoryEntry = {
        before,
        after: new Uint8ClampedArray(strip),
        ...entryMapFields(t, mapBefore, null),
        rect: { x: 0, y: 0, w: t.width, h: t.height },
        frameIndex: t.currentFrameIndex,
      };
      set((s) => {
        if (!s.texture) return;
        s.texture.history.push(entry);
        if (s.texture.history.length > HISTORY_LIMIT) s.texture.history.shift();
        s.texture.redoStack.length = 0;
        s.texture.width = newW;
        s.texture.height = newH;
        s.texture.current = new Uint8ClampedArray(strip);
        if (s.texture.animation) {
          for (let i = 0; i < transformed.length; i++) {
            s.texture.animation.frames[i].pixels = new Uint8ClampedArray(transformed[i].pixels);
            if (newHeightmap) s.texture.animation.frames[i].heightmap = new Uint8ClampedArray(transformedH[i] ?? newHeightmap.subarray(i * frameH * newW * 4, (i + 1) * frameH * newW * 4));
            if (newSpecular) s.texture.animation.frames[i].specular = new Uint8ClampedArray(transformedS[i] ?? newSpecular.subarray(i * frameH * newW * 4, (i + 1) * frameH * newW * 4));
          }
          // active frame index unchanged (frames keep order); current points at the active slice
          const active = transformed[s.texture.currentFrameIndex] ?? transformed[0];
          s.texture.current = new Uint8ClampedArray(active.pixels);
        }
        s.texture.modified = true;
        s.save = { status: 'dirty', lastSavedAt: s.save.lastSavedAt };
      });
      scheduleSave(get);
    },

    saveNow: async () => {
      const { projectId, texture, save } = get();
      if (!projectId || !texture) return;
      if (save.status === 'saving') return;
      set((s) => {
        s.save.status = 'saving';
      });
      try {
        const frames = texture.animation
          ? texture.animation.frames.map((f) => f.pixels)
          : [texture.current];
        // Build parallel map frames (heightmap / specular). Null entries are
        // preserved so the save layer knows which frames are missing maps.
        // Static textures carry their single map on baseFrames[0].
        const staticH = !texture.animation ? (texture.baseFrames[0]?.heightmap ?? null) : null;
        const staticS = !texture.animation ? (texture.baseFrames[0]?.specular ?? null) : null;
        const heightmapFrames: (Uint8ClampedArray | null)[] | undefined = texture.animation
          ? texture.animation.frames.map((f) => f.heightmap ?? null)
          : staticH
            ? [staticH]
            : undefined;
        const specularFrames: (Uint8ClampedArray | null)[] | undefined = texture.animation
          ? texture.animation.frames.map((f) => f.specular ?? null)
          : staticS
            ? [staticS]
            : undefined;
        await window.api.textures.saveFull(projectId, texture.id, {
          width: texture.width,
          height: texture.height,
          frameCount: frames.length,
          frames,
          source: texture.source,
          path: texture.path,
          name: texture.name,
          animation: texture.animation
            ? {
                interpolate: texture.animation.interpolate,
                defaultFrameTicks: texture.animation.defaultFrameTicks,
                frameTime: texture.animation.frames.map((f) => f.tickDuration),
                ...(texture.animation.frameList ? { frameList: texture.animation.frameList } : {}),
                ...(typeof texture.animation.frameWidth === 'number' && texture.animation.frameWidth > 0
                  ? { frameWidth: texture.animation.frameWidth }
                  : {}),
                ...(typeof texture.animation.frameHeight === 'number' && texture.animation.frameHeight > 0
                  ? { frameHeight: texture.animation.frameHeight }
                  : {}),
              }
            : undefined,
          heightmapFrames,
          specularFrames,
        });
        set((s) => {
          s.save = { status: 'saved', lastSavedAt: Date.now() };
          if (s.texture) {
            const snapFrames = s.texture.animation
              ? s.texture.animation.frames.map((f) => ({
                  pixels: new Uint8ClampedArray(f.pixels),
                  tickDuration: f.tickDuration,
                  ...(f.heightmap ? { heightmap: new Uint8ClampedArray(f.heightmap) } : {}),
                  ...(f.specular ? { specular: new Uint8ClampedArray(f.specular) } : {}),
                }))
              : null;
            s.texture.savedSnapshot = {
              width: s.texture.width,
              height: s.texture.height,
              current: new Uint8ClampedArray(s.texture.current),
              frames: snapFrames,
            };
          }
        });
      } catch (err) {
        console.error('Save failed', err);
        set((s) => {
          s.save = { status: 'error', lastSavedAt: s.save.lastSavedAt };
        });
      }
    },
  })),
);

function scheduleSave(get: () => ProjectStore): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    void get().saveNow();
  }, 800);
}

function pixelsEqual(a: Uint8ClampedArray, b: Uint8ClampedArray): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function framesMatchBase(t: ActiveTexture): boolean {
  if (t.animation) {
    if (t.animation.frames.length !== t.baseFrames.length) return false;
    for (let i = 0; i < t.animation.frames.length; i++) {
      if (!pixelsEqual(t.animation.frames[i].pixels, t.baseFrames[i].pixels)) return false;
    }
    return true;
  }
  return pixelsEqual(t.current, t.base);
}

export const canUndo = (): boolean => (useProject.getState().texture?.history.length ?? 0) > 0;
export const canRedo = (): boolean => (useProject.getState().texture?.redoStack.length ?? 0) > 0;
