import React, { useState } from "react";
import { Check, Disc3, Film, Heart, Play, Star, Tv } from "lucide-react";
import { MediaItem, ServerAccount } from "../types/media";
import { buildImageUrl } from "../services/jellyfinApi";

interface MediaCardProps {
  item: MediaItem;
  account: ServerAccount;
  proxyPort: number;
  landscape?: boolean;
  onClick: (item: MediaItem) => void;
  onQuickPlay?: (item: MediaItem) => void;
}

export const MediaCard: React.FC<MediaCardProps> = ({
  item,
  account,
  proxyPort,
  landscape = false,
  onClick,
  onQuickPlay,
}) => {
  const [imgError, setImgError] = useState(false);

  const imgUrl =
    buildImageUrl(
      account,
      proxyPort,
      item,
      landscape ? "Backdrop" : "Primary",
      landscape ? 640 : 440
    ) || buildImageUrl(account, proxyPort, item, "Primary", 440);

  const progressPct =
    item.UserData?.PlayedPercentage ??
    (item.UserData?.PlaybackPositionTicks && item.RunTimeTicks
      ? Math.min(100, (item.UserData.PlaybackPositionTicks / item.RunTimeTicks) * 100)
      : 0);

  const subtitle =
    item.Type === "Episode"
      ? `${item.SeriesName || ""} · S${item.ParentIndexNumber ?? 1}E${item.IndexNumber ?? 1}`
      : item.Type === "MusicAlbum" || item.Type === "Audio"
        ? item.AlbumArtist || item.Artists?.[0] || String(item.ProductionYear || "")
        : item.ProductionYear
          ? `${item.ProductionYear}${item.Genres?.[0] ? ` · ${item.Genres[0]}` : ""}`
          : item.Type;

  return (
    <div
      onClick={() => onClick(item)}
      className="group cursor-pointer flex flex-col gap-2.5 transition-all duration-200 hover:-translate-y-1"
    >
      <div
        className={`relative w-full ${
          landscape
            ? "aspect-video"
            : item.Type === "MusicAlbum"
              ? "aspect-square"
              : "aspect-[2/3]"
        } rounded-2xl overflow-hidden bg-app-subtle border border-line-subtle group-hover:border-accent/55 shadow-soft group-hover:shadow-card transition-all duration-200`}
      >
        {imgUrl && !imgError ? (
          <img
            src={imgUrl}
            alt={item.Name}
            loading="lazy"
            onError={() => setImgError(true)}
            className="w-full h-full object-cover group-hover:scale-[1.04] transition-transform duration-500 ease-out"
          />
        ) : (
          <div className="w-full h-full bg-gradient-to-br from-indigo-500/15 via-app-subtle to-amber-500/10 flex flex-col items-center justify-center p-4 text-center">
            {item.Type === "MusicAlbum" || item.Type === "Audio" ? (
              <Disc3 className="w-9 h-9 text-accent/70 mb-2" />
            ) : item.Type === "Series" || item.Type === "Episode" ? (
              <Tv className="w-9 h-9 text-accent/70 mb-2" />
            ) : (
              <Film className="w-9 h-9 text-accent/70 mb-2" />
            )}
            <span className="text-xs font-semibold text-ink-secondary line-clamp-2">
              {item.Name}
            </span>
          </div>
        )}

        {/* Subtle bottom vignette on hover */}
        <div className="absolute inset-0 bg-gradient-to-t from-black/55 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-200 pointer-events-none" />

        {/* Top Badges */}
        <div className="absolute top-2.5 left-2.5 right-2.5 flex items-center justify-between pointer-events-none">
          {item.CommunityRating ? (
            <span className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-black/65 backdrop-blur-md text-[11px] font-bold text-amber-300 border border-white/10 shadow-sm">
              <Star className="w-3 h-3 fill-amber-300 text-amber-300" />
              {item.CommunityRating.toFixed(1)}
            </span>
          ) : (
            <span />
          )}

          <div className="flex items-center gap-1">
            {item.UserData?.IsFavorite && (
              <span className="w-6 h-6 rounded-full bg-black/60 backdrop-blur-md flex items-center justify-center border border-white/10">
                <Heart className="w-3 h-3 fill-rose-400 text-rose-400" />
              </span>
            )}
            {item.UserData?.Played ? (
              <span className="w-6 h-6 rounded-full bg-emerald-500 text-white flex items-center justify-center shadow">
                <Check className="w-3.5 h-3.5 stroke-[2.5]" />
              </span>
            ) : item.UserData?.UnplayedItemCount ? (
              <span className="px-2 py-0.5 rounded-full bg-accent text-white text-[10px] font-bold shadow">
                {item.UserData.UnplayedItemCount}
              </span>
            ) : null}
          </div>
        </div>

        {/* Hover Quick Play Overlay */}
        {onQuickPlay && (
          <div className="absolute inset-0 bg-black/25 opacity-0 group-hover:opacity-100 transition-opacity duration-200 flex items-center justify-center">
            <button
              onClick={(e) => {
                e.stopPropagation();
                onQuickPlay(item);
              }}
              title="立即播放"
              className="w-12 h-12 rounded-full bg-accent hover:scale-105 active:scale-95 text-white flex items-center justify-center shadow-glow transform scale-90 group-hover:scale-100 transition-all duration-200"
            >
              <Play className="w-5 h-5 fill-white ml-0.5" />
            </button>
          </div>
        )}

        {/* Resume Progress Bar */}
        {progressPct > 0 && progressPct < 99 && (
          <div className="absolute bottom-0 inset-x-0 h-1.5 bg-black/50 backdrop-blur-sm">
            <div
              className="h-full bg-accent rounded-r-full"
              style={{ width: `${Math.max(5, progressPct)}%` }}
            />
          </div>
        )}
      </div>

      <div className="px-0.5">
        <div className="text-[13px] font-semibold text-ink truncate group-hover:text-accent transition-colors">
          {item.Name}
        </div>
        <div className="text-[11px] text-ink-muted truncate mt-0.5">{subtitle}</div>
      </div>
    </div>
  );
};
