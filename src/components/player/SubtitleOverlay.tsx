import React, { useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { findActiveSubtitleCues, type SubtitleCue } from "./subtitles";

interface SubtitleOverlayProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  currentTime: number;
  playing: boolean;
  controlsVisible: boolean;
  cues: SubtitleCue[];
  loading: boolean;
  notice?: string | null;
  fontScale?: number;
  offsetSec?: number;
}

const DARK_OUTLINE_SHADOW =
  "0 0 3px rgba(0,0,0,0.98), 0 1px 2px rgba(0,0,0,0.96), 1.2px 1.2px 0 rgba(0,0,0,0.92), -1.2px -1.2px 0 rgba(0,0,0,0.92), 1.2px -1.2px 0 rgba(0,0,0,0.92), -1.2px 1.2px 0 rgba(0,0,0,0.92), 0 3px 10px rgba(0,0,0,0.75)";

const LIGHT_OUTLINE_SHADOW =
  "0 0 3px rgba(255,255,255,0.98), 1.2px 1.2px 0 rgba(255,255,255,0.92), -1.2px -1.2px 0 rgba(255,255,255,0.92), 1.2px -1.2px 0 rgba(255,255,255,0.92), -1.2px 1.2px 0 rgba(255,255,255,0.92), 0 3px 10px rgba(0,0,0,0.65)";

export const SubtitleOverlay: React.FC<SubtitleOverlayProps> = React.memo(
  ({
    videoRef,
    currentTime,
    playing,
    controlsVisible,
    cues,
    loading,
    notice,
    fontScale = 1,
    offsetSec = 0,
  }) => {
    const [tickTime, setTickTime] = useState(currentTime);

    useEffect(() => {
      setTickTime(currentTime);
    }, [currentTime]);

    useEffect(() => {
      if (!playing || cues.length === 0) return;
      const timer = setInterval(() => {
        const v = videoRef.current;
        if (v && Number.isFinite(v.currentTime)) {
          setTickTime(v.currentTime);
        }
      }, 80);
      return () => clearInterval(timer);
    }, [playing, cues.length, videoRef]);

    const activeCues = useMemo(
      () => findActiveSubtitleCues(cues, tickTime - offsetSec),
      [cues, tickTime, offsetSec]
    );

    const topCues = activeCues.filter((c) => c.align === "top");
    const middleCues = activeCues.filter((c) => c.align === "middle");
    const bottomCues = activeCues.filter((c) => c.align === "bottom");

    const dynamicFontSize = `clamp(${Math.round(17 * fontScale)}px, ${(
      2.35 * fontScale
    ).toFixed(2)}vw, ${Math.round(30 * fontScale)}px)`;

    const renderCueList = (list: SubtitleCue[]) =>
      list.map((cue, idx) => (
        <div
          key={`${cue.start}-${cue.end}-${idx}`}
          data-testid="subtitle-cue"
          style={{
            color: cue.color || "#ffffff",
            textShadow: cue.darkText ? LIGHT_OUTLINE_SHADOW : DARK_OUTLINE_SHADOW,
            fontSize: dynamicFontSize,
          }}
          className="max-w-[88%] text-center font-semibold leading-snug whitespace-pre-line tracking-wide"
        >
          {cue.text}
        </div>
      ));

    return (
      <div
        aria-live="off"
        className="absolute inset-0 pointer-events-none select-none z-20 flex flex-col justify-between overflow-hidden"
      >
        {/* Top-aligned cues (\an7 / \an8 / \an9) */}
        <div
          className={`w-full px-6 flex flex-col items-center gap-1 transition-[margin] duration-200 ${
            controlsVisible ? "mt-16" : "mt-5"
          }`}
        >
          {renderCueList(topCues)}
        </div>

        {/* Middle-aligned cues (\an4 / \an5 / \an6) */}
        {middleCues.length > 0 && (
          <div className="w-full px-6 flex flex-col items-center gap-1">
            {renderCueList(middleCues)}
          </div>
        )}

        {/* Bottom-aligned dialogue cues & loading/fallback status pill */}
        <div
          className={`w-full px-6 flex flex-col items-center gap-1.5 transition-[margin] duration-200 ${
            controlsVisible ? "mb-20" : "mb-7"
          }`}
        >
          {loading && activeCues.length === 0 && (
            <div className="px-3 py-1 rounded-full bg-black/65 backdrop-blur-md border border-white/10 text-xs text-slate-200 flex items-center gap-1.5 shadow-lg">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#00AEEC]" />
              <span>正在提取字幕轨道…</span>
            </div>
          )}
          {!loading && notice && activeCues.length === 0 && (
            <div className="px-3.5 py-1.5 rounded-full bg-amber-950/80 backdrop-blur-md border border-amber-400/30 text-xs text-amber-200 shadow-lg">
              {notice}
            </div>
          )}
          {renderCueList(bottomCues)}
        </div>
      </div>
    );
  }
);
