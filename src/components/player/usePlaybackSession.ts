import { useEffect, useRef, useState } from "react";
import type { MediaItem, MediaSource, PlayerConfig, ServerAccount } from "../../types/media";
import {
  getPlaybackInfo,
  isGraphicalSubtitleCodec,
   reportPlaybackProgress,
  resolveDefaultSubtitleStream,
} from "../../services/jellyfinApi";

type StreamMode = "direct" | "hls";
interface Options {
  account: ServerAccount;
  item: MediaItem;
  playerConfig: PlayerConfig;
  initialMediaSourceId?: string;
  initialAudioIndex?: number;
  /** undefined = 自动按语言偏好选字幕；null = 用户显式关闭字幕；number = 指定字幕轨索引 */
  initialSubtitleIndex?: number | null;
  initialPositionSec?: number;
  /** 内嵌 MPV 模式下切换音轨直接通过 IPC 原画切轨，无需重请求 PlaybackInfo */
  liveAudioSwitch?: boolean;
}

interface PlaybackInfo {
  mediaSource?: MediaSource;
  playSessionId: string;
  audioIdx?: number;
}

// 原画 URL 不携带音轨索引。显式选轨时，仅在唯一内封音轨匹配时自动直连。
function canAutoDirect(source: MediaSource | undefined, audioIdx?: number, maxBitrate?: number | null) {
  if (!source?.SupportsDirectPlay) return false;
  if (maxBitrate && (!source.Bitrate || source.Bitrate > maxBitrate)) return false;
  if (audioIdx === undefined) return true;
  const tracks = source.MediaStreams?.filter((stream) => stream.Type === "Audio");
  return tracks?.length === 1 && !tracks[0].IsExternal && tracks[0].Index === audioIdx;
}

function makeCommitKey(
  accountId: string,
  itemId: string,
  mediaSourceId: string | undefined,
  audioIdx: number | undefined,
  maxBitrate: number | null | undefined
): string {
  return `${accountId}|${itemId}|${mediaSourceId ?? ""}|${audioIdx ?? ""}|${maxBitrate ?? ""}`;
}

/** 每个条目独立挂载。播放源和会话 ID 一起提交，避免先用临时 ID 开播。 */
export function usePlaybackSession({
  account,
  item,
  playerConfig,
  initialMediaSourceId,
  initialAudioIndex,
  initialSubtitleIndex,
  initialPositionSec,
  liveAudioSwitch = false,
}: Options) {
  const initialSource =
    item.MediaSources?.find((s) => s.Id === initialMediaSourceId) ?? item.MediaSources?.[0];
  const initialSourceSubs =
    initialSource?.MediaStreams?.filter((s) => s.Type === "Subtitle") || [];
  const syncAutoSub =
    initialSubtitleIndex === undefined && initialSourceSubs.length > 0
      ? resolveDefaultSubtitleStream(initialSourceSubs, playerConfig.defaultSubtitleLang)
      : undefined;
  const initialGraphicalSub = Boolean(
    syncAutoSub && isGraphicalSubtitleCodec(syncAutoSub.Codec)
  );

  const [audioIdx, setAudioIdx] = useState(initialAudioIndex);
  const [subIdx, setSubIdxState] = useState<number | undefined>(() => {
    if (initialSubtitleIndex === null) return undefined;
    if (initialSubtitleIndex !== undefined) return initialSubtitleIndex;
    return syncAutoSub?.Index;
  });
  const autoSubPendingRef = useRef(
    initialSubtitleIndex === undefined && !initialSource?.MediaStreams?.length
  );
  const committedKeyRef = useRef("");

  const setSubIdx = (next: number | undefined) => {
    autoSubPendingRef.current = false;
    setSubIdxState(next);
  };

  const [streamMode, setStreamMode] = useState<StreamMode>(
    playerConfig.preferDirectPlay && initialAudioIndex === undefined && !initialGraphicalSub
      ? "direct"
      : "hls"
  );
  const [info, setInfo] = useState<PlaybackInfo | null>(null);
  const [fallbackId] = useState(() => `tsukimi-${crypto.randomUUID()}`);
  const stored = (item.UserData?.PlaybackPositionTicks ?? 0) / 10_000_000;
  const position = useRef(initialPositionSec ?? (stored > 5 ? stored : 0));
  const active = useRef<PlaybackInfo | null>(null);
  const method = useRef<"DirectPlay" | "Transcode">("DirectPlay");
  const demo = account.serverType === "demo";

  useEffect(() => {
    if (demo) return;
    const effectiveKeyAudio = liveAudioSwitch ? undefined : audioIdx;
    const currentKey = makeCommitKey(
      account.id,
      item.Id,
      initialMediaSourceId,
      effectiveKeyAudio,
      playerConfig.maxStreamingBitrate
    );
    if (committedKeyRef.current === currentKey) {
      return;
    }

    let cancelled = false;
    void (async () => {
      let pb;
      try {
        pb = await getPlaybackInfo(account, item.Id, {
          mediaSourceId: initialMediaSourceId,
          audioStreamIndex: audioIdx,
          subtitleStreamIndex: subIdx,
          maxStreamingBitrate: playerConfig.maxStreamingBitrate,
        });
      } catch {
        // 部分服务器只在条目详情中给出媒体源。
      }
      if (cancelled) return;
      const sources = pb?.MediaSources?.length ? pb.MediaSources : item.MediaSources;
      const mediaSource = sources?.find((s) => s.Id === initialMediaSourceId) ?? sources?.[0];

      let resolvedGraphicalSub = false;
      if (autoSubPendingRef.current) {
        autoSubPendingRef.current = false;
        const subStreams =
          mediaSource?.MediaStreams?.filter((s) => s.Type === "Subtitle") || [];
        const autoSub = resolveDefaultSubtitleStream(
          subStreams,
          playerConfig.defaultSubtitleLang
        );
        if (autoSub) {
          resolvedGraphicalSub = isGraphicalSubtitleCodec(autoSub.Codec);
          setSubIdxState(autoSub.Index);
        }
      }

      committedKeyRef.current = makeCommitKey(
        account.id,
        item.Id,
        initialMediaSourceId,
        effectiveKeyAudio,
        playerConfig.maxStreamingBitrate
      );

      if (
        resolvedGraphicalSub ||
        (mediaSource?.SupportsDirectPlay === false &&
          mediaSource.SupportsDirectStream === false)
      ) {
        setStreamMode("hls");
      } else if (
        mediaSource?.SupportsTranscoding === false &&
        !mediaSource.TranscodingUrl &&
        canAutoDirect(mediaSource, audioIdx, playerConfig.maxStreamingBitrate)
      ) {
        // 未协商出转码流时，手拼的 HLS 清单可能可读，但分片需要额外的重封装权限。
        setStreamMode("direct");
      }
      setInfo({
        mediaSource,
        playSessionId: pb?.PlaySessionId || fallbackId,
        audioIdx,
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [
    demo,
    account.id,
    item.Id,
    initialMediaSourceId,
    audioIdx,
    liveAudioSwitch,
    playerConfig.maxStreamingBitrate,
    playerConfig.defaultSubtitleLang,
    fallbackId,
  ]);

  function report(stage: "start" | "progress" | "stop", isPaused = false) {
    const session = active.current;
    if (!session) return;
    void reportPlaybackProgress(account, stage, {
      itemId: item.Id,
      mediaSourceId: session.mediaSource?.Id,
      playSessionId: session.playSessionId,
      positionSec: position.current,
      playMethod: method.current,
      isPaused,
    });
  }

  function stop(finalPosition?: number) {
    if (!active.current) return;
    if (finalPosition !== undefined && Number.isFinite(finalPosition)) {
      position.current = finalPosition;
    }
    report("stop");
    active.current = null;
  }

  // 相同会话内的缓冲恢复、直连回退 HLS 均不重复报 start。
  function onPlaying(seconds: number, overrideMethod?: "DirectPlay" | "Transcode") {
    if (!info || !ready) return;
    if (seconds > 0 || position.current === 0) position.current = seconds;
    method.current =
      overrideMethod ?? (streamMode === "direct" ? "DirectPlay" : "Transcode");
    const starting = !active.current;
    active.current = info;
    if (starting) report("start");
  }

  function onTimeUpdate(seconds: number) {
    if (active.current && Number.isFinite(seconds)) position.current = seconds;
  }

  function setPosition(seconds: number) {
    if (Number.isFinite(seconds) && seconds >= 0) {
      position.current = seconds;
    }
  }

  const ready =
    demo || (info !== null && (liveAudioSwitch || info.audioIdx === audioIdx));
  useEffect(() => () => stop(), [info?.playSessionId]);

  return {
    audioIdx,
    setAudioIdx,
    subIdx,
    setSubIdx,
    streamMode,
    setStreamMode,
    mediaSource: info?.mediaSource ?? (demo ? initialSource : undefined),
    playSessionId: info?.playSessionId,
    ready,
    canAutoDirect: canAutoDirect(info?.mediaSource, audioIdx, playerConfig.maxStreamingBitrate),
    position,
    setPosition,
    onPlaying,
    onTimeUpdate,
    stop,
    report,
  };
}
