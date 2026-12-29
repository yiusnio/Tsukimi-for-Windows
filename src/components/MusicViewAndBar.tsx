import React, { useEffect, useRef, useState } from "react";
import {
  Disc3,
  ListMusic,
  Loader2,
  Mic2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { LyricLine, MediaItem, NavPage, ServerAccount } from "../types/media";
import {
  buildAudioStreamUrl,
  buildImageUrl,
  getAudioLyrics,
  getItems,
  reportPlaybackProgress,
} from "../services/jellyfinApi";
import { MediaCard } from "./MediaCard";

/* ==================== MUSIC HUB VIEW ==================== */
export const MusicHubView: React.FC<{
  account: ServerAccount;
  proxyPort: number;
  onNavigate: (page: NavPage) => void;
  onPlayAudio: (track: MediaItem, queue: MediaItem[]) => void;
}> = ({ account, proxyPort, onNavigate, onPlayAudio }) => {
  const [albums, setAlbums] = useState<MediaItem[]>([]);
  const [tracks, setTracks] = useState<MediaItem[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    (async () => {
      try {
        const [albumRes, trackRes] = await Promise.all([
          getItems(account, {
            includeItemTypes: "MusicAlbum",
            recursive: true,
            sortBy: "DateCreated",
            sortOrder: "Descending",
            limit: 48,
          }),
          getItems(account, {
            includeItemTypes: "Audio",
            recursive: true,
            sortBy: "DateCreated",
            sortOrder: "Descending",
            limit: 40,
          }),
        ]);
        if (!cancelled) {
          setAlbums(albumRes.Items);
          setTracks(trackRes.Items);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [account.id]);

  if (loading) {
    return (
      <div className="p-16 flex items-center justify-center text-ink-secondary gap-2">
        <Loader2 className="w-5 h-5 animate-spin text-accent" /> 正在加载音乐馆...
      </div>
    );
  }

  return (
    <div className="p-6 lg:px-8 space-y-8 pb-28 animate-fade-in">
      <div className="rounded-3xl bg-app-elevated border border-line-subtle p-6 shadow-card flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-ink flex items-center gap-2.5">
            <Disc3 className="w-6 h-6 text-accent" />
            音乐媒体馆
          </h1>
          <p className="text-xs sm:text-sm text-ink-secondary mt-1">
            支持 FLAC / Opus / MP3 无损与自适应串流、播放队列及 LRC 同步歌词
          </p>
        </div>

        {tracks.length > 0 && (
          <button
            onClick={() => onPlayAudio(tracks[0], tracks)}
            className="px-5 py-2.5 rounded-full bg-accent hover:opacity-95 active:scale-95 text-white text-sm font-semibold flex items-center gap-2 shadow-glow transition"
          >
            <Play className="w-4 h-4 fill-white" />
            畅听全部单曲 ({tracks.length})
          </button>
        )}
      </div>

      <section className="space-y-3.5">
        <div className="flex items-center gap-2">
          <span className="w-1 h-4 rounded-full bg-accent" />
          <h2 className="text-base font-bold text-ink">精选专辑 ({albums.length})</h2>
        </div>
        {albums.length === 0 ? (
          <div className="text-sm text-ink-muted py-8">当前服务器暂无音乐专辑</div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-4">
            {albums.map((alb) => (
              <MediaCard
                key={alb.Id}
                item={alb}
                account={account}
                proxyPort={proxyPort}
                onClick={(it) => onNavigate({ kind: "item", itemId: it.Id, initialItem: it })}
              />
            ))}
          </div>
        )}
      </section>

      {tracks.length > 0 && (
        <section className="space-y-3.5">
          <div className="flex items-center gap-2">
            <span className="w-1 h-4 rounded-full bg-accent" />
            <h2 className="text-base font-bold text-ink">单曲列表</h2>
          </div>
          <div className="rounded-2xl bg-app-elevated border border-line-subtle shadow-card divide-y divide-line-subtle overflow-hidden">
            {tracks.map((tr, i) => (
              <div
                key={tr.Id}
                onClick={() => onPlayAudio(tr, tracks)}
                className="group flex items-center justify-between px-5 py-3.5 hover:bg-app-hover cursor-pointer transition"
              >
                <div className="flex items-center gap-3.5 min-w-0">
                  <span className="w-6 text-xs text-ink-muted font-mono">{i + 1}</span>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-ink group-hover:text-accent truncate transition-colors">
                      {tr.Name}
                    </div>
                    <div className="text-xs text-ink-secondary truncate">
                      {tr.Artists?.join(" / ") || tr.AlbumArtist || "未知艺术家"} ·{" "}
                      {tr.Album || "单曲"}
                    </div>
                  </div>
                </div>
                <div className="w-8 h-8 rounded-full bg-accent/10 group-hover:bg-accent text-accent group-hover:text-white flex items-center justify-center transition">
                  <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};

/* ==================== PERSISTENT BOTTOM AUDIO PLAYER BAR ==================== */
interface MiniAudioPlayerBarProps {
  account: ServerAccount;
  proxyPort: number;
  currentTrack: MediaItem | null;
  queue: MediaItem[];
  sidebarCollapsed: boolean;
  onSelectTrack: (track: MediaItem) => void;
  onCloseAudio: () => void;
}

function fmtSec(s: number): string {
  if (!isFinite(s) || s < 0) return "00:00";
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

export const MiniAudioPlayerBar: React.FC<MiniAudioPlayerBarProps> = ({
  account,
  proxyPort,
  currentTrack,
  queue,
  sidebarCollapsed,
  onSelectTrack,
  onCloseAudio,
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(0.85);
  const [muted, setMuted] = useState(false);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const volumeRef = useRef(volume);
  const mutedRef = useRef(muted);
  volumeRef.current = volume;
  mutedRef.current = muted;
  const [repeatMode, setRepeatMode] = useState<"all" | "one" | "off">("all");
  const [shuffle, setShuffle] = useState(false);
  const [drawerTab, setDrawerTab] = useState<"none" | "lyrics" | "queue">("none");
  const [lyrics, setLyrics] = useState<LyricLine[]>([]);
  /** 手动重试令牌：同一首歌播放失败后，重新构建流地址并重放 */
  const [reloadToken, setReloadToken] = useState(0);
  // 随机播放使用“洗牌袋 + 历史栈”：袋内不放当前曲，播完一遍才算耗尽
  const shuffleBagRef = useRef<string[] | null>(null);
  const shuffleHistoryRef = useRef<MediaItem[]>([]);
  const sessionStartedRef = useRef(false);
  const currentTimeRef = useRef(0);
  const lastUiTimeEmitRef = useRef(0);

  useEffect(() => {
    if (!currentTrack) return;
    let cancelled = false;
    const trackId = currentTrack.Id;
    sessionStartedRef.current = false;
    currentTimeRef.current = 0;
    lastUiTimeEmitRef.current = 0;
    setLyrics([]);
    setPlaybackError(null);
    setPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    const el = audioRef.current;
    getAudioLyrics(account, currentTrack.Id)
      .then((result) => { if (!cancelled) setLyrics(result); })
      .catch((error) => {
        if (!cancelled) console.error("Failed to load audio lyrics", error);
      });
    if (!el) return () => { cancelled = true; };
    void buildAudioStreamUrl(account, proxyPort, currentTrack)
      .then((url) => {
        if (cancelled) return;
        el.src = url;
        el.volume = mutedRef.current ? 0 : volumeRef.current;
        return el.play()
          .then(() => { if (!cancelled) setPlaying(true); })
          .catch((error) => {
            if (!cancelled) {
              console.error("Failed to play audio", error);
              setPlaying(false);
              setPlaybackError(error instanceof Error ? error.message : String(error));
            }
          });
      })
      .catch((error) => {
        if (!cancelled) {
          console.error("Failed to prepare audio", error);
          setPlaying(false);
          setPlaybackError(error instanceof Error ? error.message : String(error));
        }
      });
    return () => {
      cancelled = true;
      if (sessionStartedRef.current) {
        sessionStartedRef.current = false;
        void reportPlaybackProgress(account, "stop", {
          itemId: trackId,
          positionSec: currentTimeRef.current,
        });
      }
      el.pause();
      el.removeAttribute("src");
      el.load();
    };
  }, [currentTrack?.Id, account.id, proxyPort, reloadToken]);

  useEffect(() => {
    if (!currentTrack || account.serverType === "demo") return;
    const timer = setInterval(() => {
      if (!sessionStartedRef.current) return;
      void reportPlaybackProgress(account, "progress", {
        itemId: currentTrack.Id,
        positionSec: currentTimeRef.current,
        isPaused: audioRef.current?.paused ?? true,
      });
    }, 15_000);
    return () => clearInterval(timer);
  }, [currentTrack?.Id, account.id, account.serverType]);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.volume = muted ? 0 : volume;
    }
  }, [volume, muted]);

  // 切换随机模式或队列变化时重洗牌，避免残留已播/已移除的曲目
  useEffect(() => {
    shuffleBagRef.current = null;
    shuffleHistoryRef.current = [];
  }, [shuffle, queue]);

  const transportActionsRef = useRef({
    playNext: () => {},
    playPrev: () => {},
    togglePlayback: () => {},
  });

  // 集成 Windows 系统媒体传输控件 (SMTC / Media Session API)，支持键盘多媒体键与音量浮层切歌
  useEffect(() => {
    if (!currentTrack || typeof navigator === "undefined" || !("mediaSession" in navigator)) {
      return;
    }
    try {
      const art = buildImageUrl(account, proxyPort, currentTrack, "Primary", 300);
      if (typeof MediaMetadata !== "undefined") {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: currentTrack.Name,
          artist: currentTrack.Artists?.join(" / ") || currentTrack.AlbumArtist || "Tsukimi",
          album: currentTrack.Album || "",
          artwork: art && !art.startsWith("data:image/svg") ? [{ src: art }] : [],
        });
      }
      navigator.mediaSession.playbackState = playing ? "playing" : "paused";
      const safeSet = (action: MediaSessionAction, fn: MediaSessionActionHandler | null) => {
        try {
          navigator.mediaSession.setActionHandler(action, fn);
        } catch {
          // Ignore unsupported actions
        }
      };
      safeSet("play", () => transportActionsRef.current.togglePlayback());
      safeSet("pause", () => transportActionsRef.current.togglePlayback());
      safeSet("nexttrack", () => transportActionsRef.current.playNext());
      safeSet("previoustrack", () => transportActionsRef.current.playPrev());
      safeSet("seekto", (details) => {
        if (details.seekTime !== undefined && audioRef.current) {
          audioRef.current.currentTime = details.seekTime;
          currentTimeRef.current = details.seekTime;
          setCurrentTime(details.seekTime);
        }
      });
      return () => {
        safeSet("play", null);
        safeSet("pause", null);
        safeSet("nexttrack", null);
        safeSet("previoustrack", null);
        safeSet("seekto", null);
      };
    } catch {
      return undefined;
    }
  }, [currentTrack, account, proxyPort, playing]);

  if (!currentTrack) return null;

  const coverUrl = buildImageUrl(account, proxyPort, currentTrack, "Primary", 200);
  const currentIdx = queue.findIndex((t) => t.Id === currentTrack.Id);

  const refillShuffleBag = () => {
    const ids = queue.map((t) => t.Id).filter((id) => id !== currentTrack.Id);
    for (let i = ids.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [ids[i], ids[j]] = [ids[j], ids[i]];
    }
    shuffleBagRef.current = ids;
  };

  // 队列/随机集走到底时不能只把 UI 切成暂停：音频必须真的停下，
  // 否则按钮显示暂停、声音还在放，看起来像「下一首失灵」。
  const stopPlayback = () => {
    audioRef.current?.pause();
    setPlaying(false);
  };

  const playNext = () => {
    if (queue.length === 0) return;
    if (shuffle && queue.length > 1) {
      if (shuffleBagRef.current === null) refillShuffleBag();
      if (shuffleBagRef.current && shuffleBagRef.current.length === 0) {
        if (repeatMode === "all") {
          refillShuffleBag();
        } else {
          // 随机一轮播完且未开启循环：停止，而不是无限随机
          stopPlayback();
          return;
        }
      }
      const nextId = shuffleBagRef.current?.shift();
      const next = queue.find((t) => t.Id === nextId);
      if (!next) {
        stopPlayback();
        return;
      }
      shuffleHistoryRef.current.push(currentTrack);
      onSelectTrack(next);
      return;
    }
    const nextIdx = currentIdx + 1;
    if (nextIdx < queue.length) {
      onSelectTrack(queue[nextIdx]);
    } else if (repeatMode === "all") {
      // 单曲队列时 onSelectTrack 会传入同一个对象、effect 不重跑，这里显式重载
      if (queue[0].Id === currentTrack.Id) {
        setReloadToken((n) => n + 1);
      } else {
        onSelectTrack(queue[0]);
      }
    } else {
      stopPlayback();
    }
  };

  const playPrev = () => {
    if (queue.length === 0) return;
    if (shuffle) {
      const prev = shuffleHistoryRef.current.pop();
      if (prev) {
        onSelectTrack(prev);
        return;
      }
    }
    // 当前曲目已不在队列里（例如队列被替换）：停在原地比跳到随机末曲更符合预期
    if (currentIdx < 0) {
      stopPlayback();
      return;
    }
    if (currentIdx === 0) {
      // 已是第一首：回到本曲开头，而不是绕到队列末尾
      const el = audioRef.current;
      if (el) el.currentTime = 0;
      return;
    }
    onSelectTrack(queue[currentIdx - 1]);
  };

  const togglePlayback = async () => {
    const el = audioRef.current;
    if (!el) return;
    if (playing) {
      el.pause();
      setPlaying(false);
      return;
    }
    try {
      await el.play();
      setPlaying(true);
      setPlaybackError(null);
    } catch (error) {
      setPlaying(false);
      setPlaybackError(error instanceof Error ? error.message : String(error));
    }
  };

  transportActionsRef.current = {
    playNext,
    playPrev,
    togglePlayback: () => {
      void togglePlayback();
    },
  };

  const activeLyricIdx = (() => {
    const curTicks = currentTime * 10_000_000;
    let active = -1;
    for (let i = 0; i < lyrics.length; i++) {
      if ((lyrics[i].Start ?? 0) <= curTicks) active = i;
    }
    return active;
  })();

  return (
    <>
      <audio
        ref={audioRef}
        onPlaying={(e) => {
          setPlaying(true);
          if (!sessionStartedRef.current) {
            sessionStartedRef.current = true;
            currentTimeRef.current = e.currentTarget.currentTime;
            void reportPlaybackProgress(account, "start", {
              itemId: currentTrack.Id,
              positionSec: currentTimeRef.current,
              isPaused: false,
            });
          }
        }}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(e) => {
          const t = e.currentTarget.currentTime;
          currentTimeRef.current = t;
          const now = performance.now();
          if (now - lastUiTimeEmitRef.current >= 250 || Math.abs(t - currentTime) >= 1) {
            lastUiTimeEmitRef.current = now;
            setCurrentTime(t);
          }
        }}
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration || 0)}
        onError={() => {
          // 播放中途断流/解码失败：必须落到可见错误，否则界面会一直显示“正在播放”
          const el = audioRef.current;
          if (!el || !el.currentSrc) return;
          setPlaying(false);
          setPlaybackError("音频流中断，可点击重试重新加载本曲");
        }}
        onEnded={() => {
          if (repeatMode === "one" && audioRef.current) {
            audioRef.current.currentTime = 0;
            void audioRef.current.play()
              .then(() => setPlaying(true))
              .catch((error) => {
                setPlaying(false);
                setPlaybackError(error instanceof Error ? error.message : String(error));
              });
          } else {
            playNext();
          }
        }}
      />

      {/* Slide-up Lyrics or Queue Drawer */}
      {drawerTab !== "none" && (
        <div className="fixed bottom-24 right-6 w-96 max-h-[420px] rounded-3xl bg-app-elevated/95 backdrop-blur-2xl border border-line shadow-float z-40 flex flex-col overflow-hidden animate-fade-in">
          <div className="flex items-center justify-between px-5 py-3.5 border-b border-line-subtle">
            <span className="text-xs font-bold text-ink">
              {drawerTab === "lyrics" ? "同步歌词 (Lyrics)" : `播放队列 (${queue.length})`}
            </span>
            <button
              onClick={() => setDrawerTab("none")}
              className="p-1 rounded-lg hover:bg-app-hover text-ink-muted"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="p-5 overflow-y-auto space-y-2.5 flex-1">
            {drawerTab === "lyrics" ? (
              lyrics.length === 0 ? (
                <div className="text-xs text-ink-muted text-center py-10">
                  当前曲目暂无内嵌或服务端 LRC 歌词
                </div>
              ) : (
                lyrics.map((line, i) => (
                  <div
                    key={i}
                    onClick={() => {
                      if (line.Start !== undefined && audioRef.current) {
                        audioRef.current.currentTime = line.Start / 10_000_000;
                      }
                    }}
                    className={`text-sm cursor-pointer transition py-1 ${
                      i === activeLyricIdx
                        ? "text-accent font-bold scale-[1.03] origin-left"
                        : "text-ink-secondary hover:text-ink"
                    }`}
                  >
                    {line.Text}
                  </div>
                ))
              )
            ) : (
              queue.map((item, idx) => (
                <button
                  key={item.Id}
                  type="button"
                  onClick={() =>
                    item.Id === currentTrack.Id ? setReloadToken((n) => n + 1) : onSelectTrack(item)
                  }
                  aria-label={
                    item.Id === currentTrack.Id
                      ? `重新播放「${item.Name}」`
                      : `播放「${item.Name}」`
                  }
                  className={`w-full text-left flex items-center justify-between px-3.5 py-2.5 rounded-xl cursor-pointer text-xs transition focus-visible:ring-2 focus-visible:ring-accent outline-none ${
                    item.Id === currentTrack.Id
                      ? "bg-accent/15 text-accent font-bold"
                      : "text-ink-secondary hover:text-ink hover:bg-app-hover"
                  }`}
                >
                  <span className="truncate">
                    {idx + 1}. {item.Name}
                  </span>
                  <span className="text-ink-muted shrink-0 ml-2">
                    {item.Artists?.[0] || ""}
                  </span>
                </button>
              ))
            )}
          </div>
        </div>
      )}

      {/* Persistent Frosted Bottom Bar */}
      <div className={`fixed bottom-3 right-4 ${sidebarCollapsed ? "left-[84px]" : "left-[248px]"} h-20 rounded-2xl bg-app-elevated/90 backdrop-blur-2xl border border-line-subtle px-5 py-2.5 flex items-center justify-between gap-4 z-40 shadow-float`}>
        {/* Track Info */}
        <div className="flex items-center gap-3 w-40 xl:w-64 min-w-0 shrink-0">
          <div
            className={`w-12 h-12 rounded-full overflow-hidden bg-app-subtle border-2 border-accent/30 shrink-0 flex items-center justify-center shadow-soft ${
              playing ? "animate-spin-slow" : ""
            }`}
          >
            {coverUrl ? (
              <img
                src={coverUrl}
                alt={currentTrack.Name}
                onError={(e) => {
                  // 封面 404 时隐藏，露出底下的 Disc3 占位，别让破图图标出现在播放条上
                  e.currentTarget.style.display = "none";
                }}
                className="w-full h-full object-cover"
              />
            ) : (
              <Disc3 className="w-5 h-5 text-accent" />
            )}
          </div>
          <div className="min-w-0">
            <div className="text-xs font-bold text-ink truncate">{currentTrack.Name}</div>
            <div className="text-[11px] text-ink-secondary truncate mt-0.5">
              {currentTrack.Artists?.join(" / ") || currentTrack.AlbumArtist || "Tsukimi Audio"}
            </div>
            {playbackError && (
              <div role="alert" className="text-[10px] text-rose-500 truncate mt-0.5">
                播放失败：{playbackError}
                <button
                  type="button"
                  onClick={() => setReloadToken((n) => n + 1)}
                  className="ml-1 underline hover:text-rose-400"
                >
                  重试
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Transport & Progress */}
        <div className="flex-1 min-w-0 max-w-xl flex flex-col items-center gap-1.5">
          <div className="flex items-center gap-2 sm:gap-3">
            <button
              onClick={() => setShuffle((s) => !s)}
              className={`p-1.5 rounded-full transition ${
                shuffle ? "text-accent bg-accent/10" : "text-ink-muted hover:text-ink"
              }`}
              title="随机播放"
            >
              <Shuffle className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={playPrev}
              className="p-1.5 rounded-full text-ink-secondary hover:text-ink hover:bg-app-hover transition"
            >
              <SkipBack className="w-4 h-4" />
            </button>
            <button
              onClick={() => void togglePlayback()}
              className="w-9 h-9 rounded-full bg-accent hover:opacity-95 active:scale-95 text-white flex items-center justify-center shadow-glow transition"
            >
              {playing ? (
                <Pause className="w-4 h-4 fill-white" />
              ) : (
                <Play className="w-4 h-4 fill-white ml-0.5" />
              )}
            </button>
            <button
              onClick={playNext}
              className="p-1.5 rounded-full text-ink-secondary hover:text-ink hover:bg-app-hover transition"
            >
              <SkipForward className="w-4 h-4" />
            </button>
            <button
              onClick={() =>
                setRepeatMode((m) => (m === "all" ? "one" : m === "one" ? "off" : "all"))
              }
              className={`p-1.5 rounded-full transition ${
                repeatMode !== "off"
                  ? "text-accent bg-accent/10"
                  : "text-ink-muted hover:text-ink"
              }`}
              title="循环模式"
            >
              {repeatMode === "one" ? (
                <Repeat1 className="w-3.5 h-3.5" />
              ) : (
                <Repeat className="w-3.5 h-3.5" />
              )}
            </button>
          </div>

          <div className="w-full flex items-center gap-2.5 text-[10px] text-ink-muted font-mono">
            <span>{fmtSec(currentTime)}</span>
            <input
              type="range"
              min={0}
              max={duration || 100}
              step={0.2}
              value={currentTime}
              onChange={(e) => {
                const val = Number(e.target.value);
                setCurrentTime(val);
                if (audioRef.current) audioRef.current.currentTime = val;
              }}
              className="flex-1 cursor-pointer"
            />
            <span>{fmtSec(duration)}</span>
          </div>
        </div>

        {/* Right Controls: Lyrics, Queue, Volume, Close */}
        <div className="flex items-center gap-1 sm:gap-2 w-auto xl:w-56 justify-end shrink-0">
          <button
            onClick={() => setDrawerTab((t) => (t === "lyrics" ? "none" : "lyrics"))}
            className={`p-2 rounded-xl transition ${
              drawerTab === "lyrics"
                ? "bg-accent/15 text-accent"
                : "text-ink-secondary hover:text-ink hover:bg-app-hover"
            }`}
            title="同步歌词"
          >
            <Mic2 className="w-4 h-4" />
          </button>
          <button
            onClick={() => setDrawerTab((t) => (t === "queue" ? "none" : "queue"))}
            className={`p-2 rounded-xl transition ${
              drawerTab === "queue"
                ? "bg-accent/15 text-accent"
                : "text-ink-secondary hover:text-ink hover:bg-app-hover"
            }`}
            title="播放队列"
          >
            <ListMusic className="w-4 h-4" />
          </button>

          <button
            onClick={() => setMuted((m) => !m)}
            className="p-1.5 text-ink-secondary hover:text-ink"
          >
            {muted || volume === 0 ? (
              <VolumeX className="w-4 h-4" />
            ) : (
              <Volume2 className="w-4 h-4" />
            )}
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.02}
            value={muted ? 0 : volume}
            onChange={(e) => {
              setMuted(false);
              setVolume(Number(e.target.value));
            }}
            className="hidden lg:block lg:w-12 xl:w-16 cursor-pointer"
          />

          <button
            onClick={onCloseAudio}
            className="p-1.5 rounded-lg text-ink-muted hover:text-ink hover:bg-app-hover"
            title="关闭音频栏"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>
    </>
  );
};
