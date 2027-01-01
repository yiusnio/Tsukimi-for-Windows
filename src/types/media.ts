export type ServerType = "jellyfin" | "emby" | "demo";

export interface ServerAccount {
  id: string;
  name: string;
  serverUrl: string;
  serverType: ServerType;
  username: string;
  userId: string;
  accessToken: string;
  avatarTag?: string | null;
  isAdmin: boolean;
  proxyUrl?: string | null;
  acceptInvalidCerts: boolean;
  remark?: string | null;
}

export interface PlayerConfig {
  defaultPlayer: "builtin" | "mpv" | "external";
  mpvPath: string;
  externalPlayerPath: string;
  hwdec: string;
  mpvExtraArgs: string;
  preferDirectPlay: boolean;
  maxStreamingBitrate?: number | null;
  defaultAudioLang: string;
  defaultSubtitleLang: string;
  autoPlayNext: boolean;
}

export interface VideoLaunchOptions {
  /** 省略时跟随用户设置，显式选择始终优先。 */
  target?: PlayerConfig["defaultPlayer"];
  mediaSourceId?: string;
  audioStreamIndex?: number;
  /** undefined = 自动按偏好选取字幕；null = 用户显式关闭字幕；number = 指定字幕轨索引 */
  subtitleStreamIndex?: number | null;
  overrideResumeSec?: number;
}

export interface DanmakuConfig {
  enabled: boolean;
  apiBaseUrl: string;
  appId: string;
  appSecret: string;
  opacity: number;
  fontSize: number;
  speed: number;
  displayArea: number;
  blockTop: boolean;
  blockBottom: boolean;
  blockColor: boolean;
  blockKeywords: string[];
  autoMatch: boolean;
}

export interface UiConfig {
  theme: "dark" | "light" | "system";
  accentColor: string;
  posterDensity: "compact" | "comfortable" | "spacious";
  backdropBlur: boolean;
  closeToTray: boolean;
  globalProxyUrl?: string | null;
}

export interface AppConfig {
  deviceId: string;
  activeAccountId?: string | null;
  accounts: ServerAccount[];
  player: PlayerConfig;
  danmaku: DanmakuConfig;
  ui: UiConfig;
}

export interface ServerProbeResult {
  resolvedUrl: string;
  serverName: string;
  version: string;
  serverType: "jellyfin" | "emby";
  serverId: string;
  quickConnectEnabled: boolean;
}

export interface QuickConnectInitResult {
  secret: string;
  code: string;
  resolvedUrl?: string;
}

export type MpvControlAction = "togglePause" | "pause" | "play" | "quit";

export interface RuntimeInfo {
  proxyPort: number;
  proxyCapability: string;
  platform: string;
  version: string;
}

export interface PlayerAvailability {
  mpvFound: boolean;
  mpvResolvedPath?: string | null;
  mpvConfiguredInvalid?: boolean;
  managedMpvPath?: string | null;
  externalFound: boolean;
  externalResolvedPath?: string | null;
}

export interface MpvInstallProgressEvent {
  phase: "resolving" | "downloading" | "verifying" | "extracting" | "done" | "error";
  downloadedBytes: number;
  totalBytes: number;
  progress: number;
  message: string;
}

export interface MpvInstallResult {
  config: AppConfig;
  availability: PlayerAvailability;
  versionTag: string;
  installedPath: string;
}

export type EmbeddedMpvCommand =
  | { kind: "setPause"; paused: boolean }
  | { kind: "seekAbsolute"; seconds: number; fast?: boolean }
  | { kind: "seekRelative"; delta: number }
  | { kind: "setVolume"; volume: number; muted: boolean }
  | { kind: "setSpeed"; rate: number }
  | { kind: "setAudioTrack"; mpvAudioId: number }
  | { kind: "setSubtitleTrack"; mpvSubtitleId?: number | null; externalUrl?: string | null }
  | { kind: "setSubtitleStyle"; scale: number; delaySec: number };

export interface EmbeddedMpvStateEvent {
  sessionToken: string;
  itemId: string;
  positionSec: number;
  durationSec: number;
  bufferedSec: number;
  paused: boolean;
  buffering: boolean;
  videoReady: boolean;
  eofReached: boolean;
  ended: boolean;
  error?: string | null;
}

export interface MpvProgressEvent {
  itemId: string;
  title: string;
  positionSec: number;
  durationSec: number;
  paused: boolean;
  active: boolean;
  /** 后端上报的用户可见异常（管道连接失败、外部播放器不回报进度等） */
  error?: string | null;
}

export interface DanmakuComment {
  time: number;
  mode: number; // 1 = scroll, 4 = bottom, 5 = top
  fontSize: number;
  color: number; // 24-bit RGB integer e.g. 0xFFFFFF
  text: string;
}

export interface DanmakuEpisodeMatch {
  animeId: number;
  animeTitle: string;
  episodeId: number;
  episodeTitle: string;
}

/* Jellyfin / Emby Domain Models */
export interface UserItemData {
  PlaybackPositionTicks?: number;
  PlayCount?: number;
  IsFavorite?: boolean;
  Played?: boolean;
  PlayedPercentage?: number;
  UnplayedItemCount?: number;
}

export interface MediaStream {
  Index: number;
  Type: "Video" | "Audio" | "Subtitle" | "EmbeddedImage";
  Codec?: string;
  Language?: string;
  DisplayTitle?: string;
  Title?: string;
  IsDefault?: boolean;
  IsForced?: boolean;
  IsExternal?: boolean;
  DeliveryMethod?: "Encode" | "Embed" | "External" | "Hls" | (string & {});
  DeliveryUrl?: string;
  Width?: number;
  Height?: number;
  BitRate?: number;
  Channels?: number;
  ChannelLayout?: string;
  VideoRange?: string;
  VideoRangeType?: string;
  Profile?: string;
}

export interface MediaSource {
  Id: string;
  Name?: string;
  Path?: string;
  Container?: string;
  Size?: number;
  Bitrate?: number;
  SupportsDirectPlay?: boolean;
  SupportsDirectStream?: boolean;
  SupportsTranscoding?: boolean;
  TranscodingUrl?: string;
  DirectStreamUrl?: string;
  MediaStreams?: MediaStream[];
}

export interface MediaPerson {
  Id: string;
  Name: string;
  Role?: string;
  Type?: string; // Actor, Director, Writer, GuestStar
  PrimaryImageTag?: string;
}

export interface MediaItem {
  Id: string;
  Name: string;
  OriginalTitle?: string;
  SortName?: string;
  Type:
    | "Movie"
    | "Series"
    | "Season"
    | "Episode"
    | "BoxSet"
    | "Audio"
    | "MusicAlbum"
    | "MusicArtist"
    | "CollectionFolder"
    | "Folder"
    | "Playlist"
    | "Person"
    | (string & {});
  CollectionType?:
    | "movies"
    | "tvshows"
    | "music"
    | "boxsets"
    | "playlists"
    | (string & {});
  Overview?: string;
  Taglines?: string[];
  Genres?: string[];
  Tags?: string[];
  ProductionYear?: number;
  PremiereDate?: string;
  EndDate?: string;
  Status?: string;
  OfficialRating?: string;
  CommunityRating?: number;
  CriticRating?: number;
  RunTimeTicks?: number;
  ImageTags?: Record<string, string>;
  BackdropImageTags?: string[];
  ParentBackdropImageTags?: string[];
  ParentBackdropItemId?: string;
  SeriesId?: string;
  SeriesName?: string;
  SeriesPrimaryImageTag?: string;
  SeasonId?: string;
  SeasonName?: string;
  IndexNumber?: number; // Episode or Track number
  ParentIndexNumber?: number; // Season or Disc number
  Album?: string;
  AlbumId?: string;
  AlbumPrimaryImageTag?: string;
  Artists?: string[];
  AlbumArtist?: string;
  ArtistItems?: { Id: string; Name: string }[];
  Studios?: { Id?: string; Name: string }[];
  People?: MediaPerson[];
  MediaSources?: MediaSource[];
  UserData?: UserItemData;
  ProviderIds?: Record<string, string>;
  LockData?: boolean;
  ChildCount?: number;
  RecursiveItemCount?: number;
  // Demo helper fields
  demoPosterGradient?: string;
  demoVideoUrl?: string;
  demoAudioFreq?: number;
}

export interface ItemsResult {
  Items: MediaItem[];
  TotalRecordCount: number;
}

export interface LyricLine {
  Start?: number; // ticks (10,000,000 = 1s)
  Text: string;
}

export interface RemoteSearchResult {
  Name: string;
  ProductionYear?: number;
  ImageUrl?: string;
  SearchProviderName?: string;
  Overview?: string;
  ProviderIds?: Record<string, string>;
}

export interface ItemImageInfo {
  ImageType: string;
  ImageIndex?: number;
  Width?: number;
  Height?: number;
  Size?: number;
  ImageTag?: string;
}

export interface RemoteImageInfo {
  ProviderName?: string;
  Url: string;
  ThumbnailUrl?: string;
  Width?: number;
  Height?: number;
  Language?: string;
  CommunityRating?: number;
  Type?: string;
}

export interface ServerSystemInfo {
  ServerName: string;
  Version: string;
  ProductName?: string;
  OperatingSystem?: string;
  OperatingSystemDisplayName?: string;
  SystemArchitecture?: string;
  HasPendingRestart?: boolean;
  HasUpdateAvailable?: boolean;
}

export interface ServerSession {
  Id: string;
  UserName?: string;
  Client?: string;
  DeviceName?: string;
  ApplicationVersion?: string;
  LastActivityDate?: string;
  NowPlayingItem?: MediaItem;
  PlayState?: {
    PositionTicks?: number;
    IsPaused?: boolean;
    PlayMethod?: string;
  };
}

export interface ScheduledTask {
  Id: string;
  Name: string;
  Description?: string;
  Category?: string;
  State?: "Idle" | "Running" | "Cancelling" | string;
  CurrentProgressPercentage?: number;
  LastExecutionResult?: {
    Status?: string;
    StartTimeUtc?: string;
    EndTimeUtc?: string;
  };
}

export interface ActivityLogEntry {
  Id: number | string;
  Name: string;
  ShortOverview?: string;
  Type?: string;
  Date: string;
  Severity?: string;
}

export type NavPage =
  | { kind: "home" }
  | { kind: "library"; library: MediaItem }
  | { kind: "item"; itemId: string; initialItem?: MediaItem }
  | { kind: "person"; personId: string; personName?: string }
  | { kind: "search"; initialQuery?: string }
  | { kind: "favorites" }
  | { kind: "collections" }
  | { kind: "music" }
  | { kind: "admin" }
  | { kind: "accounts" }
  | { kind: "settings" };
