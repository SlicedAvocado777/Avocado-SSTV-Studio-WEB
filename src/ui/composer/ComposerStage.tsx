import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import Konva from 'konva';
import { applyOklabGrayscaleRgba } from '../../dsp';
import type { ImageBuffer, SstvModeSpec } from '../../dsp';
import { formatMessage, useI18n } from '../../i18n';
import { getExportPixelRatio, getLogicalArtboardSize } from './types';
import type { ComposerLayer, ImageLayer, TextLayer } from './types';

export interface ComposerStageHandle {
  /**
   * Exports the composited high-resolution logical artboard (without handles/guides/overlays).
   * Downstream TX Preview & TX Encoder downscale this buffer via `resampleImage()`.
   */
  exportHighResBuffer: () => ImageBuffer | null;
}

interface ComposerStageProps {
  readonly mode: SstvModeSpec;
  readonly logicalSize?: { readonly width: number; readonly height: number };
  readonly outputSize?: { readonly width: number; readonly height: number };
  readonly backgroundColor: string;
  readonly grayscalePreview: boolean;
  readonly highContrastPreview?: boolean;
  readonly invertPreview?: boolean;
  readonly layers: readonly ComposerLayer[];
  readonly selectedId: string | null;
  readonly keepAspectRatio: boolean;
  readonly txScanLine: number | null;
  readonly txTotalLines?: number;
  readonly isMobile?: boolean;
  readonly maxDisplayHeightPx?: number;
  readonly allowFullWidth?: boolean;
  readonly onSelect: (id: string | null) => void;
  readonly onUpdateLayer: (
    id: string,
    patch: Partial<ComposerLayer>,
    commitHistory?: boolean,
  ) => void;
}

const FONT_MAP: Record<TextLayer['fontFamily'], string> = {
  sans: '"Noto Sans TC", "Inter", system-ui, sans-serif',
  serif: '"Noto Serif TC", "Shippori Mincho", Georgia, serif',
  mono: 'ui-monospace, "SFMono-Regular", Menlo, monospace',
};

function getTouchDistance(t1: Touch, t2: Touch): number {
  return Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
}

function getTouchCenter(t1: Touch, t2: Touch): { x: number; y: number } {
  return {
    x: (t1.clientX + t2.clientX) * 0.5,
    y: (t1.clientY + t2.clientY) * 0.5,
  };
}

interface PixelPerfectMatch {
  readonly layer: ImageLayer;
  readonly rightAngle: 0 | 90 | 180 | 270;
}

/**
 * Detects when the composition is a single un-cropped, axis-aligned (0/90/180/270 deg)
 * image layer whose natural pixel dimensions exactly match the target output resolution
 * (`outW x outH`). In that case we bypass Konva's 960x720 canvas upscaling + downstream
 * downscaling round-trip and export bit-exact 1:1 source pixels directly.
 */
function getPixelPerfectMatch(
  layers: readonly ComposerLayer[],
  logicalW: number,
  logicalH: number,
  outW: number,
  outH: number,
): PixelPerfectMatch | null {
  let activeLayer: ImageLayer | null = null;
  for (const l of layers) {
    if (!l.visible) continue;
    if (l.type !== 'image' || activeLayer !== null) return null;
    activeLayer = l;
  }
  if (!activeLayer || activeLayer.naturalWidth <= 0 || activeLayer.naturalHeight <= 0) {
    return null;
  }

  const normRot = ((activeLayer.rotation % 360) + 360) % 360;
  const rightAngle = ((Math.round(normRot / 90) * 90) % 360) as 0 | 90 | 180 | 270;
  const isRightAngle =
    Math.abs(normRot - rightAngle) < 0.05 || Math.abs(normRot - 360) < 0.05;
  if (!isRightAngle) return null;

  const swapped = rightAngle === 90 || rightAngle === 270;
  const effNaturalW = swapped ? activeLayer.naturalHeight : activeLayer.naturalWidth;
  const effNaturalH = swapped ? activeLayer.naturalWidth : activeLayer.naturalHeight;
  if (effNaturalW !== outW || effNaturalH !== outH) return null;

  const visW = swapped ? activeLayer.height : activeLayer.width;
  const visH = swapped ? activeLayer.width : activeLayer.height;
  if (
    Math.abs(activeLayer.x - logicalW / 2) > 0.75 ||
    Math.abs(activeLayer.y - logicalH / 2) > 0.75 ||
    Math.abs(visW - logicalW) > 0.75 ||
    Math.abs(visH - logicalH) > 0.75
  ) {
    return null;
  }

  return { layer: activeLayer, rightAngle };
}

/**
 * Interactive high-resolution logical Konva.js Stage:
 * - Resolution-decoupled logical coordinates (`logicalWidth x 720`) so switching SSTV modes
 *   never rescales or crops user artwork.
 * - Two-finger touch strictly performs Pinch Scale + Pan ONLY (rotation locked out).
 * - Dedicated prominent >= 44x44px touch rotation handle with magnetic 0/90/180/270 deg snap (±4°).
 * - Magnetic snapping to canvas edges, center axes, and other layer edges with live hairline guides.
 */
export const ComposerStage = forwardRef<ComposerStageHandle, ComposerStageProps>(
  function ComposerStage(
    {
      mode,
      logicalSize,
      outputSize,
      backgroundColor,
      grayscalePreview,
      highContrastPreview = false,
      invertPreview = false,
      layers,
      selectedId,
      keepAspectRatio,
      txScanLine,
      txTotalLines,
      isMobile = false,
      maxDisplayHeightPx,
      allowFullWidth = false,
      onSelect,
      onUpdateLayer,
    },
    ref,
  ) {
    const { t } = useI18n();
    const wrapperRef = useRef<HTMLDivElement | null>(null);
    const stageMountRef = useRef<HTMLDivElement | null>(null);
    const stageRef = useRef<Konva.Stage | null>(null);
    const contentLayerRef = useRef<Konva.Layer | null>(null);
    const uiLayerRef = useRef<Konva.Layer | null>(null);
    const guideGroupRef = useRef<Konva.Group | null>(null);
    const transformerRef = useRef<Konva.Transformer | null>(null);
    const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());
    const grayscaleImageCacheRef = useRef<Map<string, HTMLCanvasElement>>(new Map());
    const grayscalePreviewRef = useRef(grayscalePreview);
    grayscalePreviewRef.current = grayscalePreview;
    const isExportingRef = useRef(false);
    const [imageVersion, setImageVersion] = useState(0);
    const [containerWidth, setContainerWidth] = useState(480);
    const [viewportHeight, setViewportHeight] = useState(
      typeof window !== 'undefined' ? window.innerHeight : 900,
    );

    const logical = logicalSize ?? getLogicalArtboardSize(mode);
    const outW = outputSize?.width ?? mode.width;
    const outH = outputSize?.height ?? mode.height;
    // Uniform fit-to-frame scaling constrained by both container width and viewport height:
    // keeps even tall 1809x2400 WEFAX charts 100% visible with zero inner scrollbars that
    // conflict with mobile touch dragging / pinch-zoom gestures.
    const maxDisplayW = allowFullWidth
      ? Math.max(180, containerWidth - 16)
      : Math.max(180, Math.min(containerWidth - 16, 640));
    const defaultMaxDisplayH = isMobile
      ? Math.max(240, Math.min(460, Math.round(viewportHeight * 0.54)))
      : Math.max(320, Math.min(600, Math.round(viewportHeight * 0.64)));
    const maxDisplayH = maxDisplayHeightPx ?? defaultMaxDisplayH;
    const fitScale = Math.min(
      maxDisplayW / Math.max(1, logical.width),
      maxDisplayH / Math.max(1, logical.height),
    );
    const displayW = Math.max(120, Math.round(logical.width * fitScale));
    const displayH = Math.max(48, Math.round(logical.height * fitScale));
    const scaleXToStage = displayW / logical.width;
    const scaleYToStage = displayH / logical.height;

    const stateRef = useRef({
      onSelect,
      onUpdateLayer,
      layers,
      backgroundColor,
      selectedId,
      logicalW: logical.width,
      logicalH: logical.height,
      scaleXToStage,
      scaleYToStage,
    });
    stateRef.current = {
      onSelect,
      onUpdateLayer,
      layers,
      backgroundColor,
      selectedId,
      logicalW: logical.width,
      logicalH: logical.height,
      scaleXToStage,
      scaleYToStage,
    };

    const oscRef = useRef<{
      lastW: number;
      prevW: number;
      lastAtMs: number;
      lockedMaxW: number | null;
    }>({ lastW: 0, prevW: 0, lastAtMs: 0, lockedMaxW: null });

    // Release scrollbar-bounce width lock when artboard aspect or manual height changes
    useEffect(() => {
      oscRef.current.lockedMaxW = null;
    }, [logical.width, logical.height, maxDisplayHeightPx]);

    useEffect(() => {
      const el = wrapperRef.current;
      if (!el) return;
      const update = () => {
        const w = el.clientWidth;
        if (w <= 0) return;

        const now = performance.now();
        const st = oscRef.current;

        if (w !== st.lastW) {
          // Detect rapid 2-state A -> B -> A oscillation caused by a vertical scrollbar
          // toggling on/off at borderline viewport heights, and latch to the narrower width.
          const delta = Math.abs(w - st.lastW);
          if (
            w === st.prevW &&
            delta >= 8 &&
            delta <= 24 &&
            now - st.lastAtMs < 300
          ) {
            st.lockedMaxW = Math.min(w, st.lastW);
          } else if (
            st.lockedMaxW !== null &&
            (w < st.lockedMaxW || w > st.lockedMaxW + 24)
          ) {
            st.lockedMaxW = null;
          }

          st.prevW = st.lastW;
          st.lastW = w;
          st.lastAtMs = now;
        }

        const effectiveW = st.lockedMaxW !== null ? Math.min(w, st.lockedMaxW) : w;
        setContainerWidth((prev) => (prev === effectiveW ? prev : effectiveW));
      };
      const onResize = () => {
        oscRef.current.lockedMaxW = null;
        setViewportHeight(window.innerHeight);
        update();
      };
      update();
      const ro = new ResizeObserver(update);
      ro.observe(el);
      window.addEventListener('resize', onResize);
      return () => {
        ro.disconnect();
        window.removeEventListener('resize', onResize);
      };
    }, []);

    // Preload HTMLImageElement instances
    useEffect(() => {
      let alive = true;
      for (const layer of layers) {
        if (layer.type !== 'image') continue;
        if (imageCacheRef.current.has(layer.src)) continue;
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
          if (!alive) return;
          imageCacheRef.current.set(layer.src, img);
          setImageVersion((v) => v + 1);
        };
        img.src = layer.src;
      }
      return () => {
        alive = false;
      };
    }, [layers]);

    const clearSnapGuides = () => {
      const g = guideGroupRef.current;
      if (!g) return;
      g.destroyChildren();
      uiLayerRef.current?.batchDraw();
    };

    const drawSnapGuides = (verticalStops: number[], horizontalStops: number[]) => {
      const g = guideGroupRef.current;
      if (!g) return;
      const { logicalW, logicalH, scaleXToStage: sx, scaleYToStage: sy } = stateRef.current;
      g.destroyChildren();

      for (const vx of verticalStops) {
        const isCenter = Math.abs(vx - logicalW / 2) < 1;
        g.add(
          new Konva.Line({
            points: [vx * sx, 0, vx * sx, logicalH * sy],
            stroke: isCenter ? '#8C4A3B' : '#4A5D4E',
            strokeWidth: 1,
            dash: isCenter ? [4, 3] : [2, 2],
            listening: false,
          }),
        );
      }

      for (const hy of horizontalStops) {
        const isCenter = Math.abs(hy - logicalH / 2) < 1;
        g.add(
          new Konva.Line({
            points: [0, hy * sy, logicalW * sx, hy * sy],
            stroke: isCenter ? '#8C4A3B' : '#4A5D4E',
            strokeWidth: 1,
            dash: isCenter ? [4, 3] : [2, 2],
            listening: false,
          }),
        );
      }

      uiLayerRef.current?.batchDraw();
    };

    /**
     * Applies magnetic snapping in logical artboard coordinates for `draggedNode`
     * against canvas edges, canvas center lines, and other visible layer edges/centers.
     */
    const applyMagneticSnap = (draggedNode: Konva.Node, draggedId: string) => {
      const contentLayer = contentLayerRef.current;
      if (!contentLayer) return;
      const { logicalW, logicalH, scaleXToStage: sx, scaleYToStage: sy } = stateRef.current;

      // Visual snap threshold ~10px converted to logical coordinates
      const tolX = 10 / Math.max(0.1, sx);
      const tolY = 10 / Math.max(0.1, sy);

      const xTargets: number[] = [0, logicalW / 2, logicalW];
      const yTargets: number[] = [0, logicalH / 2, logicalH];

      // Include edges & centers of other visible layers
      for (const child of contentLayer.getChildren()) {
        const cid = child.id();
        if (!cid || cid === draggedId || child.name() === 'artboard-bg') continue;
        const box = child.getClientRect({ relativeTo: contentLayer });
        xTargets.push(box.x, box.x + box.width / 2, box.x + box.width);
        yTargets.push(box.y, box.y + box.height / 2, box.y + box.height);
      }

      const box = draggedNode.getClientRect({ relativeTo: contentLayer });
      const nodeXPoints = [box.x, box.x + box.width / 2, box.x + box.width];
      const nodeYPoints = [box.y, box.y + box.height / 2, box.y + box.height];

      let bestDx = 0;
      let bestDistX = tolX + 1;
      let snappedXTarget: number | null = null;

      for (const target of xTargets) {
        for (const pt of nodeXPoints) {
          const dist = Math.abs(target - pt);
          if (dist <= tolX && dist < bestDistX) {
            bestDistX = dist;
            bestDx = target - pt;
            snappedXTarget = target;
          }
        }
      }

      let bestDy = 0;
      let bestDistY = tolY + 1;
      let snappedYTarget: number | null = null;

      for (const target of yTargets) {
        for (const pt of nodeYPoints) {
          const dist = Math.abs(target - pt);
          if (dist <= tolY && dist < bestDistY) {
            bestDistY = dist;
            bestDy = target - pt;
            snappedYTarget = target;
          }
        }
      }

      if (snappedXTarget !== null) {
        draggedNode.x(draggedNode.x() + bestDx);
      }
      if (snappedYTarget !== null) {
        draggedNode.y(draggedNode.y() + bestDy);
      }

      const vGuides = snappedXTarget !== null ? [snappedXTarget] : [];
      const hGuides = snappedYTarget !== null ? [snappedYTarget] : [];
      if (vGuides.length > 0 || hGuides.length > 0) {
        drawSnapGuides(vGuides, hGuides);
      } else {
        clearSnapGuides();
      }
    };

    // Initialize Konva Stage once
    useEffect(() => {
      const mount = stageMountRef.current;
      if (!mount) return;

      const stage = new Konva.Stage({
        container: mount,
        width: displayW,
        height: displayH,
      });

      const contentLayer = new Konva.Layer();
      const uiLayer = new Konva.Layer();
      const guideGroup = new Konva.Group({ listening: false });

      // Cap contentLayer DPR at 2x so live OKLab grayscale preview stays crisp & fast on 3x phones
      if (typeof window !== 'undefined' && window.devicePixelRatio > 2) {
        contentLayer.getCanvas().setPixelRatio(2);
      }

      // True OKLab perceptual grayscale post-pass on the artboard content canvas
      // (keeps uiLayer selection handles & snap guides crisp and colored, and skipped during export)
      contentLayer.on('draw', () => {
        if (!grayscalePreviewRef.current || isExportingRef.current) return;
        const nativeCanvas = contentLayer.getNativeCanvasElement();
        if (!nativeCanvas || nativeCanvas.width <= 0 || nativeCanvas.height <= 0) return;
        const nativeCtx = nativeCanvas.getContext('2d');
        if (!nativeCtx) return;
        try {
          const imgData = nativeCtx.getImageData(0, 0, nativeCanvas.width, nativeCanvas.height);
          applyOklabGrayscaleRgba(imgData.data);
          nativeCtx.putImageData(imgData, 0, 0);
        } catch {
          // Ignore tainted canvas errors if any cross-origin image lacks CORS headers
        }
      });

      const transformer = new Konva.Transformer({
        keepRatio: true,
        rotateEnabled: true,
        // Cardinal angle magnetic snapping (0 / 90 / 180 / 270 deg within +/- 4 deg)
        rotationSnaps: [0, 90, 180, 270],
        rotationSnapTolerance: 4,
        borderStroke: '#4A5D4E',
        borderStrokeWidth: 1,
        anchorStroke: '#4A5D4E',
        anchorFill: '#FAF9F6',
        anchorSize: 14,
        anchorCornerRadius: 2,
        padding: 4,
        rotateAnchorOffset: 34,
        anchorStyleFunc: (anchor) => {
          if (anchor.hasName('rotater')) {
            // Prominent dedicated rotation handle with >= 44x44px touch hit zone
            anchor.width(18);
            anchor.height(18);
            anchor.offsetX(9);
            anchor.offsetY(9);
            anchor.cornerRadius(9);
            anchor.fill('#4A5D4E');
            anchor.stroke('#FAF9F6');
            anchor.strokeWidth(2);
            anchor.hitStrokeWidth(36);
          } else {
            // Resize handles with generous touch hit zone
            anchor.hitStrokeWidth(30);
          }
        },
        boundBoxFunc: (oldBox, newBox) => {
          if (Math.abs(newBox.width) < 16 || Math.abs(newBox.height) < 16) {
            return oldBox;
          }
          return newBox;
        },
      });

      uiLayer.add(guideGroup);
      uiLayer.add(transformer);
      stage.add(contentLayer);
      stage.add(uiLayer);

      // Deselect on artboard background tap
      stage.on('mousedown touchstart', (e) => {
        if (e.target === stage || e.target.name() === 'artboard-bg') {
          clearSnapGuides();
          stateRef.current.onSelect(null);
        }
      });

      // Two-finger gesture: STRICTLY Pinch Scale + Two-Finger Pan ONLY.
      // Rotation is completely locked out during two-finger touch gestures!
      let pinchLastDist: number | null = null;
      let pinchLastCenter: { x: number; y: number } | null = null;
      let pinchActiveLayerId: string | null = null;
      let pinchLockedRotation: number | null = null;

      stage.on('touchstart', (e) => {
        const touches = e.evt.touches;
        if (touches.length === 2 && stateRef.current.selectedId) {
          e.evt.preventDefault();
          const current = stateRef.current.layers.find(
            (l) => l.id === stateRef.current.selectedId,
          );
          if (!current || current.locked) return;
          pinchLastDist = getTouchDistance(touches[0], touches[1]);
          pinchLastCenter = getTouchCenter(touches[0], touches[1]);
          pinchActiveLayerId = current.id;
          pinchLockedRotation = current.rotation;
          // Stop any active single-finger Konva drag on the node so pan stays smooth
          const node = contentLayer.findOne(`#${current.id}`);
          node?.stopDrag();
        }
      });

      stage.on('touchmove', (e) => {
        const touches = e.evt.touches;
        if (
          touches.length === 2 &&
          pinchLastDist !== null &&
          pinchLastCenter !== null &&
          pinchActiveLayerId
        ) {
          e.evt.preventDefault();
          const newDist = getTouchDistance(touches[0], touches[1]);
          const newCenter = getTouchCenter(touches[0], touches[1]);
          const scaleFactor = newDist / Math.max(10, pinchLastDist);
          const dxLogical =
            (newCenter.x - pinchLastCenter.x) / Math.max(0.1, stateRef.current.scaleXToStage);
          const dyLogical =
            (newCenter.y - pinchLastCenter.y) / Math.max(0.1, stateRef.current.scaleYToStage);

          pinchLastDist = newDist;
          pinchLastCenter = newCenter;

          const current = stateRef.current.layers.find((l) => l.id === pinchActiveLayerId);
          if (!current || current.locked) return;

          const lockedRot = pinchLockedRotation ?? current.rotation;

          if (current.type === 'image') {
            stateRef.current.onUpdateLayer(
              current.id,
              {
                x: current.x + dxLogical,
                y: current.y + dyLogical,
                width: Math.max(24, current.width * scaleFactor),
                height: Math.max(24, current.height * scaleFactor),
                rotation: lockedRot, // Strictly locked!
              },
              false,
            );
          } else {
            stateRef.current.onUpdateLayer(
              current.id,
              {
                x: current.x + dxLogical,
                y: current.y + dyLogical,
                scaleX: Math.max(0.2, current.scaleX * scaleFactor),
                scaleY: Math.max(0.2, current.scaleY * scaleFactor),
                rotation: lockedRot, // Strictly locked!
              },
              false,
            );
          }
        }
      });

      stage.on('touchend touchcancel', (e) => {
        if (pinchActiveLayerId && e.evt.touches.length < 2) {
          const current = stateRef.current.layers.find((l) => l.id === pinchActiveLayerId);
          if (current) {
            stateRef.current.onUpdateLayer(current.id, {}, true);
          }
          pinchLastDist = null;
          pinchLastCenter = null;
          pinchActiveLayerId = null;
          pinchLockedRotation = null;
          clearSnapGuides();
        }
      });

      stageRef.current = stage;
      contentLayerRef.current = contentLayer;
      uiLayerRef.current = uiLayer;
      guideGroupRef.current = guideGroup;
      transformerRef.current = transformer;

      return () => {
        stage.destroy();
        stageRef.current = null;
        contentLayerRef.current = null;
        uiLayerRef.current = null;
        guideGroupRef.current = null;
        transformerRef.current = null;
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Sync Stage display dimensions and logical-to-display scaling
    useEffect(() => {
      const stage = stageRef.current;
      const contentLayer = contentLayerRef.current;
      if (!stage || !contentLayer) return;
      stage.width(displayW);
      stage.height(displayH);
      contentLayer.scale({ x: scaleXToStage, y: scaleYToStage });
      contentLayer.batchDraw();
    }, [displayW, displayH, scaleXToStage, scaleYToStage]);

    // Sync Transformer aspect ratio lock
    useEffect(() => {
      const tr = transformerRef.current;
      if (!tr) return;
      tr.keepRatio(keepAspectRatio);
      tr.forceUpdate();
      uiLayerRef.current?.batchDraw();
    }, [keepAspectRatio]);

    // Rebuild Konva content nodes in logical coordinates
    useEffect(() => {
      const contentLayer = contentLayerRef.current;
      const transformer = transformerRef.current;
      const uiLayer = uiLayerRef.current;
      if (!contentLayer || !transformer || !uiLayer) return;

      contentLayer.destroyChildren();

      const bgRect = new Konva.Rect({
        name: 'artboard-bg',
        x: 0,
        y: 0,
        width: logical.width,
        height: logical.height,
        fill: backgroundColor,
      });
      contentLayer.add(bgRect);

      let selectedNode: Konva.Node | null = null;

      for (const layer of layers) {
        if (!layer.visible) continue;

        if (layer.type === 'image') {
          const htmlImg = imageCacheRef.current.get(layer.src);
          if (!htmlImg) continue;

          let imageSource: HTMLImageElement | HTMLCanvasElement = htmlImg;
          if (layer.grayscale) {
            const cachedGray = grayscaleImageCacheRef.current.get(layer.src);
            if (cachedGray) {
              imageSource = cachedGray;
            } else {
              const w = htmlImg.naturalWidth || htmlImg.width;
              const h = htmlImg.naturalHeight || htmlImg.height;
              if (w > 0 && h > 0) {
                const off = document.createElement('canvas');
                off.width = w;
                off.height = h;
                const octx = off.getContext('2d');
                if (octx) {
                  octx.drawImage(htmlImg, 0, 0, w, h);
                  const imgData = octx.getImageData(0, 0, w, h);
                  applyOklabGrayscaleRgba(imgData.data);
                  octx.putImageData(imgData, 0, 0);
                  grayscaleImageCacheRef.current.set(layer.src, off);
                  imageSource = off;
                }
              }
            }
          }

          const node = new Konva.Image({
            id: layer.id,
            image: imageSource,
            x: layer.x,
            y: layer.y,
            width: layer.width,
            height: layer.height,
            offsetX: layer.width / 2,
            offsetY: layer.height / 2,
            scaleX: layer.flipX ? -1 : 1,
            scaleY: layer.flipY ? -1 : 1,
            rotation: layer.rotation,
            opacity: layer.opacity,
            draggable: !layer.locked,
          });

          node.on('mousedown touchstart', () => {
            stateRef.current.onSelect(layer.id);
          });

          node.on('dragmove', () => {
            applyMagneticSnap(node, layer.id);
          });

          node.on('dragend', () => {
            clearSnapGuides();
            stateRef.current.onUpdateLayer(layer.id, { x: node.x(), y: node.y() }, true);
          });

          node.on('transform', () => {
            applyMagneticSnap(node, layer.id);
          });

          node.on('transformend', () => {
            clearSnapGuides();
            const sx = Math.abs(node.scaleX());
            const sy = Math.abs(node.scaleY());
            const nextW = Math.max(16, node.width() * sx);
            const nextH = Math.max(16, node.height() * sy);
            node.scaleX(layer.flipX ? -1 : 1);
            node.scaleY(layer.flipY ? -1 : 1);
            stateRef.current.onUpdateLayer(
              layer.id,
              {
                x: node.x(),
                y: node.y(),
                width: nextW,
                height: nextH,
                rotation: node.rotation(),
              },
              true,
            );
          });

          contentLayer.add(node);
          if (layer.id === selectedId && !layer.locked) {
            selectedNode = node;
          }
        } else {
          const group = new Konva.Group({
            id: layer.id,
            x: layer.x,
            y: layer.y,
            rotation: layer.rotation,
            scaleX: layer.scaleX,
            scaleY: layer.scaleY,
            opacity: layer.opacity,
            draggable: !layer.locked,
          });

          const fontStyle = `${layer.italic ? 'italic ' : ''}${layer.bold ? 'bold' : 'normal'}`.trim();
          const textNode = new Konva.Text({
            text: layer.text || ' ',
            fontSize: layer.fontSize,
            fontFamily: FONT_MAP[layer.fontFamily],
            fontStyle,
            align: layer.align,
            fill: layer.fill,
            stroke: layer.strokeWidth > 0 ? layer.stroke : undefined,
            strokeWidth: layer.strokeWidth,
            fillAfterStrokeEnabled: true,
            shadowEnabled: layer.shadowEnabled,
            shadowColor: '#232220',
            shadowBlur: 8,
            shadowOffsetX: 2,
            shadowOffsetY: 2,
            shadowOpacity: 0.75,
            padding: layer.bgBoxEnabled ? 14 : 4,
          });

          const tw = textNode.width();
          const th = textNode.height();
          group.offsetX(tw / 2);
          group.offsetY(th / 2);

          if (layer.bgBoxEnabled) {
            group.add(
              new Konva.Rect({
                x: 0,
                y: 0,
                width: tw,
                height: th,
                fill: layer.bgBoxColor,
                cornerRadius: 4,
              }),
            );
          }

          group.add(textNode);

          group.on('mousedown touchstart', () => {
            stateRef.current.onSelect(layer.id);
          });

          group.on('dragmove', () => {
            applyMagneticSnap(group, layer.id);
          });

          group.on('dragend', () => {
            clearSnapGuides();
            stateRef.current.onUpdateLayer(layer.id, { x: group.x(), y: group.y() }, true);
          });

          group.on('transform', () => {
            applyMagneticSnap(group, layer.id);
          });

          group.on('transformend', () => {
            clearSnapGuides();
            stateRef.current.onUpdateLayer(
              layer.id,
              {
                x: group.x(),
                y: group.y(),
                scaleX: group.scaleX(),
                scaleY: group.scaleY(),
                rotation: group.rotation(),
              },
              true,
            );
          });

          contentLayer.add(group);
          if (layer.id === selectedId && !layer.locked) {
            selectedNode = group;
          }
        }
      }

      transformer.nodes(selectedNode ? [selectedNode] : []);
      contentLayer.batchDraw();
      uiLayer.batchDraw();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [layers, backgroundColor, logical.width, logical.height, selectedId, imageVersion]);

    // Re-draw artboard whenever OKLab grayscale preview toggles
    useEffect(() => {
      contentLayerRef.current?.draw();
    }, [grayscalePreview]);

    // Expose crisp high-resolution logical artboard export (downscaled downstream by resampleImage),
    // with an automatic 1:1 pixel-perfect fast path when a single image layer matches outW x outH.
    useImperativeHandle(
      ref,
      () => ({
        exportHighResBuffer(): ImageBuffer | null {
          const { layers: curLayers, backgroundColor: curBg } = stateRef.current;

          // Automatic 1:1 pixel-perfect pass-through (zero upscaling/downscaling round-trip)
          const pp = getPixelPerfectMatch(curLayers, logical.width, logical.height, outW, outH);
          if (pp) {
            const { layer, rightAngle } = pp;
            const htmlImg = imageCacheRef.current.get(layer.src);
            if (htmlImg) {
              const nw = htmlImg.naturalWidth || layer.naturalWidth;
              const nh = htmlImg.naturalHeight || layer.naturalHeight;
              let imageSource: HTMLImageElement | HTMLCanvasElement = htmlImg;
              if (layer.grayscale) {
                const cachedGray = grayscaleImageCacheRef.current.get(layer.src);
                if (cachedGray) {
                  imageSource = cachedGray;
                } else if (nw > 0 && nh > 0) {
                  const off = document.createElement('canvas');
                  off.width = nw;
                  off.height = nh;
                  const octx = off.getContext('2d');
                  if (octx) {
                    octx.imageSmoothingEnabled = false;
                    octx.drawImage(htmlImg, 0, 0, nw, nh);
                    const grayData = octx.getImageData(0, 0, nw, nh);
                    applyOklabGrayscaleRgba(grayData.data);
                    octx.putImageData(grayData, 0, 0);
                    grayscaleImageCacheRef.current.set(layer.src, off);
                    imageSource = off;
                  }
                }
              }

              const canvas = document.createElement('canvas');
              canvas.width = outW;
              canvas.height = outH;
              const ctx = canvas.getContext('2d');
              if (ctx) {
                ctx.imageSmoothingEnabled = false;
                ctx.fillStyle = curBg;
                ctx.fillRect(0, 0, outW, outH);
                ctx.globalAlpha = layer.opacity;

                // Exact integer affine matrix matching Konva:
                // translate(outW/2, outH/2) * rotate(rightAngle) * scale(sx, sy) * translate(-nw/2, -nh/2)
                const cos = rightAngle === 0 ? 1 : rightAngle === 180 ? -1 : 0;
                const sin = rightAngle === 90 ? 1 : rightAngle === 270 ? -1 : 0;
                const sx = layer.flipX ? -1 : 1;
                const sy = layer.flipY ? -1 : 1;
                const a = cos * sx;
                const b = sin * sx;
                const c = -sin * sy;
                const d = cos * sy;
                const e = (outW - a * nw - c * nh) / 2;
                const f = (outH - b * nw - d * nh) / 2;

                ctx.setTransform(a, b, c, d, e, f);
                ctx.drawImage(imageSource, 0, 0, nw, nh);
                ctx.setTransform(1, 0, 0, 1, 0, 0);

                const imgData = ctx.getImageData(0, 0, outW, outH);
                return {
                  width: imgData.width,
                  height: imgData.height,
                  data: new Uint8ClampedArray(imgData.data),
                };
              }
            }
          }

          const contentLayer = contentLayerRef.current;
          if (!contentLayer) return null;

          const prevScale = { x: contentLayer.scaleX(), y: contentLayer.scaleY() };
          isExportingRef.current = true;
          try {
            contentLayer.scale({ x: 1, y: 1 });
            contentLayer.draw();

            const canvas = contentLayer.toCanvas({
              x: 0,
              y: 0,
              width: logical.width,
              height: logical.height,
              pixelRatio: getExportPixelRatio(logical.height, outH),
            });

            const ctx = canvas.getContext('2d');
            if (!ctx) return null;
            const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
            return {
              width: imgData.width,
              height: imgData.height,
              data: new Uint8ClampedArray(imgData.data),
            };
          } finally {
            isExportingRef.current = false;
            contentLayer.scale(prevScale);
            contentLayer.batchDraw();
          }
        },
      }),
      // The output can change alone: many modes share one logical artboard
      [logical.width, logical.height, outW, outH],
    );

    const isPixelPerfect =
      getPixelPerfectMatch(layers, logical.width, logical.height, outW, outH) !== null;

    const effectiveTxTotal = txTotalLines ?? outH;
    const scanPercent =
      txScanLine !== null && effectiveTxTotal > 0
        ? Math.min(100, Math.max(0, (txScanLine / effectiveTxTotal) * 100))
        : null;

    const filterParts: string[] = [];
    if (highContrastPreview) filterParts.push('contrast(1.45)');
    if (invertPreview) filterParts.push('invert(100%)');
    const stageFilter = filterParts.length > 0 ? filterParts.join(' ') : undefined;

    return (
      <div ref={wrapperRef} className="w-full">
        <div
          data-w95-stage-outer="true"
          className="flex w-full justify-center bg-[var(--bg-paper)] p-1"
        >
          <div
            data-w95-canvas-frame="true"
            className="relative box-content overflow-hidden border border-[var(--border-hairline)] bg-[var(--ink-deep-canvas)]"
            style={{
              width: displayW,
              height: displayH,
              touchAction: 'none',
              filter: stageFilter,
            }}
          >
            <div ref={stageMountRef} className="h-full w-full" />

            {scanPercent !== null && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-x-0 z-10 h-[2px] bg-[var(--accent-terracotta)]"
                style={{ top: `${scanPercent}%` }}
              />
            )}
          </div>
        </div>

        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--ink-secondary)] tabular-nums">
          <span>
            {formatMessage(t.composer.stageOutputMeta, {
              w: outW,
              h: outH,
              lw: logical.width,
              lh: logical.height,
            })}
            {isPixelPerfect ? ' · 1:1' : ''}
            {grayscalePreview ? t.composer.stageGrayscaleTag : ''}
          </span>
          <span>{t.composer.stageGestureHint}</span>
        </div>
      </div>
    );
  },
);
