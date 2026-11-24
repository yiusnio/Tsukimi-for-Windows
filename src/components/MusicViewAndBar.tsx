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
      <div className="p-16 flex items-center justify-center text-slate-400 gap-2">
        <Loader2 className="w-5 h-5 animate-spin text-indigo-400" /> 正在加载音乐馆...
      </div>
    );
  }

  return (
    <div className="p-6 space-y-8 pb-28 animate-fade-in">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2.5">
            <Disc3 className="w-6 h-6 text-indigo-400" />
            音乐媒体馆
          </h1>
          <p className="text-xs text-slate-400 mt-1">
            支持 FLAC / Opus / MP3 无损与自适应串流、播放队列及 LRC 同步歌词
          </p>
        </div>

        {tracks.length > 0 && (
          <button
            onClick={() => onPlayAudio(tracks[0], tracks)}
            className="px-4 py-2.5 rounded-xl bg-indigo-500 hover:bg-indigo-400 text-white text-sm font-semibold flex items-center gap-2 shadow-lg transition"
          >
            <Play className="w-4 h-4 fill-white" />
            随机畅听全部单曲 ({tracks.length})
          </button>
        )}
      </div>

      <section className="space-y-3">
        <h2 className="text-base font-semibold text-slate-100">精选专辑 ({albums.length})</h2>
        {albums.length === 0 ? (
          <div className="text-sm text-slate-500 py-8">当前服务器暂无音乐专辑</div>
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
        <section className="space-y-3">
          <h2 className="text-base font-semibold text-slate-100">单曲列表</h2>
          <div className="rounded-2xl bg-[#161925] border border-white/[0.06] divide-y divide-white/[0.05]">
            {tracks.map((tr, i) => (
              <div
                key={tr.Id}
                onClick={() => onPlayAudio(tr, tracks)}
                className="flex items-center justify-between px-4 py-3 hover:bg-white/[0.05] cursor-pointer transition"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-6 text-xs text-slate-500 font-mono">{i + 1}</span>
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-slate-100 truncate">{tr.Name}</div>
                    <div className="text-xs text-slate-400 truncate">
                      {tr.Artists?.join(" / ") || tr.AlbumArtist || "未知艺术家"} ·{" "}
                      {tr.Album || "单曲"}
                    </div>
                  </div>
                </div>
                <Play className="w-4 h-4 text-indigo-400 shrink-0" />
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
  onSelectTrack,
  onCloseAudio,
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(0.85);
  const [muted, setMuted] = useState(false);
  const [repeatMode, setRepeatMode] = useState<"all" | "one" | "off">("all");
  const [shuffle, setShuffle] = useState(false);
  const [drawerTab, setDrawerTab] = useState<"none" | "lyrics" | "queue">("none");
  const [lyrics, setLyrics] = useState<LyricLine[]>([]);

  useEffect(() => {
    if (!currentTrack) return;
    getAudioLyrics(account, currentTrack.Id).then(setLyrics);
    const el = audioRef.current;
    if (!el) return;
    el.src = buildAudioStreamUrl(account, proxyPort, currentTrack);
    el.volume = muted ? 0 : volume;
    el.play()
      .then(() => setPlaying(true))
      .catch(() => setPlaying(false));
  }, [currentTrack?.Id, account.id, proxyPort]);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.volume = muted ? 0 : volume;
    }
  }, [volume, muted]);

  if (!currentTrack) return null;

  const coverUrl = buildImageUrl(account, proxyPort, currentTrack, "Primary", 200);
  const currentIdx = queue.findIndex((t) => t.Id === currentTrack.Id);

  const playNext = () => {
    if (queue.length === 0) return;
    if (shuffle && queue.length > 1) {
      const rand = queue[Math.floor(Math.random() * queue.length)];
      onSelectTrack(rand);
      return;
    }
    const nextIdx = currentIdx + 1;
    if (nextIdx < queue.length) {
      onSelectTrack(queue[nextIdx]);
    } else if (repeatMode === "all") {
      onSelectTrack(queue[0]);
    } else {
      setPlaying(false);
    }
  };

  const playPrev = () => {
    if (queue.length === 0) return;
    const prevIdx = currentIdx > 0 ? currentIdx - 1 : queue.length - 1;
    onSelectTrack(queue[prevIdx]);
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
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration || 0)}
        onEnded={() => {
          if (repeatMode === "one" && audioRef.current) {
            audioRef.current.currentTime = 0;
            audioRef.current.play();
          } else {
            playNext();
          }
        }}
      />

      {/* Slide-up Lyrics or Queue Drawer */}
      {drawerTab !== "none" && (
        <div className="fixed bottom-20 right-6 w-96 max-h-[420px] rounded-2xl bg-[#161a27]/95 backdrop-blur-xl border border-white/10 shadow-2xl z-40 flex flex-col overflow-hidden animate-fade-in">
          <div className="flex items-center justify-between px-4 py-3 border-b border-white/[0.07]">
            <span className="text-xs font-semibold text-slate-200">
              {drawerTab === "lyrics" ? "同步歌词 (Lyrics)" : `播放队列 (${queue.length})`}
            </span>
            <button
              onClick={() => setDrawerTab("none")}
              className="p-1 rounded hover:bg-white/10 text-slate-400"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="p-4 overflow-y-auto space-y-2.5 flex-1">
            {drawerTab === "lyrics" ? (
              lyrics.length === 0 ? (
                <div className="text-xs text-slate-500 text-center py-10">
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
                        ? "text-indigo-300 font-semibold scale-[1.02] origin-left"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {line.Text}
                  </div>
                ))
              )
            ) : (
              queue.map((item, idx) => (
                <div
                  key={item.Id}
                  onClick={() => onSelectTrack(item)}
                  className={`flex items-center justify-between px-3 py-2 rounded-xl cursor-pointer text-xs ${
                    item.Id === currentTrack.Id
                      ? "bg-indigo-500/20 text-indigo-200 font-semibold"
                      : "text-slate-300 hover:bg-white/[0.05]"
                  }`}
                >
                  <span className="truncate">
                    {idx + 1}. {item.Name}
                  </span>
                  <span className="text-slate-500 shrink-0 ml-2">
                    {item.Artists?.[0] || ""}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Persistent Bottom Bar */}
      <div className="h-18 bg-[#141824]/95 backdrop-blur-xl border-t border-white/[0.08] px-4 py-2.5 flex items-center justify-between gap-4 shrink-0 z-30">
        {/* Track Info */}
        <div className="flex items-center gap-3 w-64 min-w-0">
          <div className="w-11 h-11 rounded-xl overflow-hidden bg-slate-800 border border-white/10 shrink-0 flex items-center justify-center">
            {coverUrl ? (
              <img src={coverUrl} alt={currentTrack.Name} className="w-full h-full object-cover" />
            ) : (
              <Disc3 className="w-5 h-5 text-indigo-400 animate-spin" />
            )}
          </div>
          <div className="min-w-0">
            <div className="text-xs font-semibold text-slate-100 truncate">
              {currentTrack.Name}
            </div>
            <div className="text-[11px] text-slate-400 truncate">
              {currentTrack.Artists?.join(" / ") || currentTrack.AlbumArtist || "Tsukimi Audio"}
            </div>
          </div>
        </div>

        {/* Transport & Progress */}
        <div className="flex-1 max-w-xl flex flex-col items-center gap-1">
          <div className="flex items-center gap-3">
            <button
              onClick={() => setShuffle((s) => !s)}
              className={`p-1.5 rounded-lg transition ${
                shuffle ? "text-indigo-400" : "text-slate-400 hover:text-slate-200"
              }`}
              title="随机播放"
            >
              <Shuffle className="w-3.5 h-3.5" />
            </button>
            <button
              onClick={playPrev}
              className="p-1.5 rounded-lg text-slate-200 hover:bg-white/10 transition"
            >
              <SkipBack className="w-4 h-4" />
            </button>
            <button
              onClick={() => {
                const el = audioRef.current;
                if (!el) return;
                if (playing) {
                  el.pause();
                  setPlaying(false);
                } else {
                  el.play();
                  setPlaying(true);
                }
              }}
              className="w-8 h-8 rounded-full bg-indigo-500 hover:bg-indigo-400 text-white flex items-center justify-center shadow"
            >
              {playing ? (
                <Pause className="w-4 h-4 fill-white" />
              ) : (
                <Play className="w-4 h-4 fill-white ml-0.5" />
              )}
            </button>
            <button
              onClick={playNext}
              className="p-1.5 rounded-lg text-slate-200 hover:bg-white/10 transition"
            >
              <SkipForward className="w-4 h-4" />
            </button>
            <button
              onClick={() =>
                setRepeatMode((m) => (m === "all" ? "one" : m === "one" ? "off" : "all"))
              }
              className={`p-1.5 rounded-lg transition ${
                repeatMode !== "off" ? "text-indigo-400" : "text-slate-400 hover:text-slate-200"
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

          <div className="w-full flex items-center gap-2 text-[10px] text-slate-400 font-mono">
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
              className="flex-1 h-1 accent-indigo-400 cursor-pointer"
            />
            <span>{fmtSec(duration)}</span>
          </div>
        </div>

        {/* Right Controls: Lyrics, Queue, Volume, Close */}
        <div className="flex items-center gap-2 w-56 justify-end">
          <button
            onClick={() => setDrawerTab((t) => (t === "lyrics" ? "none" : "lyrics"))}
            className={`p-1.5 rounded-lg transition ${
              drawerTab === "lyrics"
                ? "bg-indigo-500/20 text-indigo-300"
                : "text-slate-400 hover:text-slate-200"
            }`}
            title="同步歌词"
          >
            <Mic2 className="w-4 h-4" />
          </button>
          <button
            onClick={() => setDrawerTab((t) => (t === "queue" ? "none" : "queue"))}
            className={`p-1.5 rounded-lg transition ${
              drawerTab === "queue"
                ? "bg-indigo-500/20 text-indigo-300"
                : "text-slate-400 hover:text-slate-200"
            }`}
            title="播放队列"
          >
            <ListMusic className="w-4 h-4" />
          </button>

          <button
            onClick={() => setMuted((m) => !m)}
            className="p-1.5 text-slate-400 hover:text-slate-200"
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
            className="w-16 h-1 accent-indigo-400 cursor-pointer"
          />

          <button
            onClick={onCloseAudio}
            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-200"
            title="关闭音频栏"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>
    </>
  );
};
