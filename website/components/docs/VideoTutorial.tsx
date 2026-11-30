"use client";

import { FiPlayCircle, FiExternalLink } from "react-icons/fi";

interface VideoTutorialProps {
  src?: string;
  poster?: string;
  videoId?: string;
  title: string;
  description?: string;
  duration?: string;
}

export default function VideoTutorial({
  src,
  poster,
  videoId,
  title,
  description,
  duration,
}: VideoTutorialProps) {
  const youtubeUrl = videoId
    ? `https://www.youtube.com/watch?v=${videoId}`
    : undefined;
  const embedUrl = videoId
    ? `https://www.youtube.com/embed/${videoId}`
    : undefined;

  return (
    <div className="not-prose my-8 rounded-[2px] border border-[var(--border)] bg-[var(--recessed)] p-5">
      <div className="mb-3 flex items-center gap-3">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[2px] bg-[var(--accent)] text-[#FDFCF9]">
          <FiPlayCircle className="h-4 w-4" />
        </div>
        <div className="flex-1">
          <h4 className="m-0 font-display text-base font-bold text-[var(--ink)]">
            {title}
          </h4>
          {duration && (
            <span className="font-mono text-[11px] uppercase tracking-[0.06em] text-[var(--ink-muted)]">
              DURATION: {duration}
            </span>
          )}
        </div>
      </div>

      {description && (
        <p className="mb-4 text-sm text-[var(--ink-secondary)]">
          {description}
        </p>
      )}

      <div className="aspect-video overflow-hidden rounded-[2px] border border-[var(--border-strong)] bg-[#0C0C0B]">
        {src ? (
          <video
            src={src}
            poster={poster}
            controls
            controlsList="nodownload"
            onContextMenu={(e) => e.preventDefault()}
            playsInline
            preload="metadata"
            aria-label={title}
            className="h-full w-full bg-[#0C0C0B] object-contain"
          />
        ) : embedUrl ? (
          <iframe
            src={embedUrl}
            title={title}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
            className="h-full w-full"
          />
        ) : null}
      </div>

      {!src && youtubeUrl ? (
        <a
          href={youtubeUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-3 inline-flex items-center gap-1.5 font-mono text-xs font-semibold uppercase tracking-[0.06em] text-[var(--accent)] hover:underline"
        >
          <span>Watch on YouTube</span>
          <FiExternalLink className="h-3.5 w-3.5" />
        </a>
      ) : null}
    </div>
  );
}
