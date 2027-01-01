import React, { useEffect, useMemo, useRef } from "react";
import type { DanmakuComment, DanmakuConfig, ServerType } from "../../types/media";

interface ActiveBullet {
  id: number;
  text: string;
  colorHex: string;
  mode: number; // 1 scroll, 4 bottom, 5 top
  track: number;
  x: number;
  width: number;
  elapsed: number;
  duration: number;
}

function intColorToHex(color: number, blockColor: boolean): string {
  if (blockColor || !color) return "#ffffff";
  return `#${(color & 0xffffff).toString(16).padStart(6, "0")}`;
}

/** 二分查找首个 time >= targetTime 的弹幕下标，支持 10 万条弹幕 O(log N) 快速定位 */
export function lowerBoundDanmaku(comments: DanmakuComment[], targetTime: number): number {
  let lo = 0;
  let hi = comments.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (comments[mid].time < targetTime) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

export interface ExternalClockSync {
  baseSec: number;
  perfAt: number;
}

interface UseDanmakuCanvasOptions {
  canvasRef: React.RefObject<HTMLCanvasElement | null>;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  demoTimeRef: React.MutableRefObject<number>;
  externalClockRef?: React.MutableRefObject<ExternalClockSync>;
  useExternalClock?: boolean;
  serverType: ServerType;
  comments: DanmakuComment[];
  danmakuConfig: DanmakuConfig;
  danmakuOffset: number;
  playing: boolean;
  playbackRate: number;
}

export function useDanmakuCanvas({
  canvasRef,
  videoRef,
  demoTimeRef,
  externalClockRef,
  useExternalClock = false,
  serverType,
  comments,
  danmakuConfig,
  danmakuOffset,
  playing,
  playbackRate,
}: UseDanmakuCanvasOptions) {
  const activeBulletsRef = useRef<ActiveBullet[]>([]);
  const cursorIdxRef = useRef<number>(0);
  const lastMediaTimeRef = useRef<number>(0);
  const bulletIdSeq = useRef<number>(1);

  const normalizedBlockKeywords = useMemo(
    () =>
      (danmakuConfig.blockKeywords || [])
        .map((kw) => kw.trim().toLowerCase())
        .filter(Boolean),
    [danmakuConfig.blockKeywords]
  );

  // 弹幕列表切换（自动匹配、手动选集或本地导入）时复位游标与场上弹幕
  useEffect(() => {
    activeBulletsRef.current = [];
    const rawTime =
      useExternalClock && externalClockRef
        ? externalClockRef.current.baseSec
        : serverType === "demo"
          ? demoTimeRef.current
          : videoRef.current?.currentTime || 0;
    const currentMediaTime = rawTime - danmakuOffset;
    cursorIdxRef.current = lowerBoundDanmaku(comments, currentMediaTime);
    lastMediaTimeRef.current = currentMediaTime;
  }, [comments]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let rafId = 0;
    let lastFrameTs = performance.now();
    let logicalWidth = 1;
    let logicalHeight = 1;

    const fontSize = danmakuConfig.fontSize || 24;
    const fontSpec = `600 ${fontSize}px "Microsoft YaHei UI", "Segoe UI", sans-serif`;

    const syncSize = () => {
      if (!canvas.parentElement) return;
      const rect = canvas.parentElement.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      logicalWidth = Math.max(1, rect.width);
      logicalHeight = Math.max(1, rect.height);
      canvas.width = Math.max(1, Math.floor(logicalWidth * dpr));
      canvas.height = Math.max(1, Math.floor(logicalHeight * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.font = fontSpec;
    };
    syncSize();

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && canvas.parentElement) {
      resizeObserver = new ResizeObserver(() => {
        syncSize();
        if (!playing) paintFrame(performance.now(), true);
      });
      resizeObserver.observe(canvas.parentElement);
    } else {
      window.addEventListener("resize", syncSize);
    }

    // 弹幕关闭或无弹幕时清空一次画布并彻底休眠，不占用空闲帧 GPU/CPU
    if (!danmakuConfig.enabled || comments.length === 0) {
      ctx.clearRect(0, 0, logicalWidth, logicalHeight);
      if (!danmakuConfig.enabled) {
        activeBulletsRef.current = [];
      }
      return () => {
        resizeObserver?.disconnect();
        window.removeEventListener("resize", syncSize);
      };
    }

    function paintFrame(now: number, staticPass: boolean) {
      if (!ctx) return;
      const dt = staticPass ? 0 : Math.min(0.1, (now - lastFrameTs) / 1000);
      lastFrameTs = now;

      const width = logicalWidth;
      const height = logicalHeight;
      ctx.clearRect(0, 0, width, height);

      const rawTime =
        useExternalClock && externalClockRef
          ? externalClockRef.current.baseSec +
            (playing && !staticPass
              ? Math.min(
                  0.25,
                  Math.max(0, (now - externalClockRef.current.perfAt) / 1000)
                ) * playbackRate
              : 0)
          : serverType === "demo"
            ? demoTimeRef.current
            : videoRef.current?.currentTime || 0;
      const mediaTime = rawTime - danmakuOffset;

      // Detect seek jump (> 1.8s) and reposition via O(log N) binary search
      if (Math.abs(mediaTime - lastMediaTimeRef.current) > 1.8) {
        activeBulletsRef.current = [];
        cursorIdxRef.current = lowerBoundDanmaku(comments, mediaTime);
      }
      lastMediaTimeRef.current = mediaTime;

      const lineHeight = fontSize + 10;
      const topInset = 64;
      const bottomInset = 96;
      const usableHeight = Math.max(lineHeight * 2, height - topInset - bottomInset);
      const maxTracks = Math.max(
        2,
        Math.floor((usableHeight * danmakuConfig.displayArea) / lineHeight)
      );
      ctx.font = fontSpec;

      if (playing && !staticPass) {
        while (
          cursorIdxRef.current < comments.length &&
          comments[cursorIdxRef.current].time <= mediaTime + 0.08
        ) {
          const c = comments[cursorIdxRef.current];
          cursorIdxRef.current++;

          if (mediaTime - c.time > 1.2) continue;
          if (c.mode === 5 && danmakuConfig.blockTop) continue;
          if (c.mode === 4 && danmakuConfig.blockBottom) continue;
          if (normalizedBlockKeywords.length > 0) {
            const lowerText = c.text.toLowerCase();
            if (normalizedBlockKeywords.some((kw) => lowerText.includes(kw))) {
              continue;
            }
          }

          const textWidth = ctx.measureText(c.text).width;
          let chosenTrack = -1;
          for (let t = 0; t < maxTracks; t++) {
            const occupied = activeBulletsRef.current.some((b) => {
              if (b.track !== t) return false;
              if (b.mode !== 1 || c.mode !== 1) return true;
              return b.x + b.width > width - 36;
            });
            if (!occupied) {
              chosenTrack = t;
              break;
            }
          }

          if (chosenTrack >= 0) {
            activeBulletsRef.current.push({
              id: bulletIdSeq.current++,
              text: c.text,
              colorHex: intColorToHex(c.color, danmakuConfig.blockColor),
              mode: c.mode,
              track: chosenTrack,
              x: c.mode === 1 ? width : (width - textWidth) / 2,
              width: textWidth,
              elapsed: 0,
              duration: c.mode === 1 ? 8.5 / danmakuConfig.speed : 4.2,
            });
          }
        }
      }

      ctx.globalAlpha = danmakuConfig.opacity;
      ctx.lineJoin = "round";
      ctx.lineWidth = 3.2;
      ctx.strokeStyle = "rgba(0, 0, 0, 0.82)";

      const survivors: ActiveBullet[] = [];
      for (const b of activeBulletsRef.current) {
        if (b.mode === 1) {
          if (playing && !staticPass) {
            const pxPerSec = ((width + b.width) / b.duration) * playbackRate;
            b.x -= pxPerSec * dt;
          }
          if (b.x + b.width < -20) continue;
          const y = topInset + (b.track + 1) * lineHeight;
          ctx.strokeText(b.text, b.x, y);
          ctx.fillStyle = b.colorHex;
          ctx.fillText(b.text, b.x, y);
          survivors.push(b);
        } else {
          // 固定弹幕（顶部/底部）仅在播放推进时扣减存活时长，暂停观看字幕时不会自己消失
          if (playing && !staticPass) {
            b.elapsed += dt * playbackRate;
          }
          if (b.elapsed > b.duration) continue;
          const y =
            b.mode === 4
              ? height - bottomInset - b.track * lineHeight
              : topInset + (b.track + 1) * lineHeight;
          const cx = (width - b.width) / 2;
          ctx.strokeText(b.text, cx, y);
          ctx.fillStyle = b.colorHex;
          ctx.fillText(b.text, cx, y);
          survivors.push(b);
        }
      }
      activeBulletsRef.current = survivors;
    }

    // 暂停态只绘制一次静止画面并停止 RAF 空转
    if (!playing) {
      paintFrame(performance.now(), true);
      return () => {
        resizeObserver?.disconnect();
        window.removeEventListener("resize", syncSize);
      };
    }

    const renderLoop = (now: number) => {
      paintFrame(now, false);
      rafId = requestAnimationFrame(renderLoop);
    };

    rafId = requestAnimationFrame(renderLoop);
    return () => {
      cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      window.removeEventListener("resize", syncSize);
    };
  }, [
    canvasRef,
    videoRef,
    demoTimeRef,
    externalClockRef,
    useExternalClock,
    comments,
    danmakuConfig,
     normalizedBlockKeywords,
    danmakuOffset,
    playing,
    playbackRate,
    serverType,
  ]);
}
