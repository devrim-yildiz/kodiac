import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useWindowVirtualizer } from "@tanstack/react-virtual";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { EllipsisVertical, Eye, Info, Play, X } from "lucide-react";
import type { Title } from "../types";
import { episodeCode, formatTime, idPath } from "../types";
import { useTitles } from "../titles";
import { Empty, PlayIntentButton, ScrollRow, TitleCard } from "./shared";
import { OpticalArtwork } from "../aether/OpticalArtwork";

export function ContinueWatching({
  items,
  onPlay,
  onOpen,
}: {
  items: Title[];
  onPlay: (item: Title) => void;
  onOpen: (item: Title) => void;
}) {
  const mark = useTitles((s) => s.watched);
  const change = (item: Title, watched: boolean) =>
    void mark(item, watched).catch(() =>
      window.dispatchEvent(
        new CustomEvent("kodiac-notice", {
          detail: "That change could not be saved. Try again.",
        }),
      ),
    );
  if (!items.length) return null;
  return (
    <ScrollRow
      title="Continue watching"
      className="continue-section"
      trackClass="continue-shelf"
    >
      {items.map((item) => {
        const seconds = (item.position_ticks || 0) / 10_000_000;
        const percent = item.runtime_seconds
          ? Math.min(100, (seconds / item.runtime_seconds) * 100)
          : 0;
        return (
          <div className="resume-cell" key={item.id}>
            <PlayIntentButton
              item={item}
              className="resume-card"
              onClick={() => onPlay(item)}
              aria-label={`${item.next_up ? "Play next:" : "Resume"} ${item.title}`}
            >
              <div className="resume-image">
                <OpticalArtwork
                  info={
                    item.kind === "episode"
                      ? item.artwork?.poster
                      : item.artwork?.backdrop
                  }
                  src={`/api/v1/items/${idPath(item.id)}/${item.kind === "episode" ? "poster" : "backdrop"}`}
                  title={item.title}
                />
                <span className="resume-play">
                  <Play size={21} fill="currentColor" />
                </span>
                <span className="remaining">
                  {item.next_up
                    ? "Next episode"
                    : item.runtime_seconds
                      ? `${Math.max(1, Math.ceil((item.runtime_seconds - seconds) / 60))} min left`
                      : formatTime(seconds)}
                </span>
                {!item.next_up && (
                  <div
                    className="watch-line"
                    role="progressbar"
                    aria-label={`Progress for ${item.title}`}
                    aria-valuenow={Math.round(percent)}
                    aria-valuemin={0}
                    aria-valuemax={100}
                  >
                    <span style={{ width: `${percent}%` }} />
                  </div>
                )}
              </div>
              <h3>{item.show_title || item.title}</h3>
              <p>
                {item.show_title
                  ? [
                      episodeCode(
                        item.season_number,
                        item.episode_number,
                        item.episode_label,
                      ),
                      item.title,
                    ]
                      .filter(Boolean)
                      .join(" · ")
                  : item.year}
              </p>
            </PlayIntentButton>
            <Menu.Root>
              <Menu.Trigger asChild>
                <button
                  className="round-button resume-more"
                  aria-label={`Options for ${item.title}`}
                >
                  <EllipsisVertical size={18} />
                </button>
              </Menu.Trigger>
              <Menu.Portal>
                <Menu.Content className="menu glass" align="end" sideOffset={6}>
                  <Menu.Item
                    className="menu-item"
                    onSelect={() => onOpen(item)}
                  >
                    <Info size={17} />{" "}
                    {item.show_title ? "All episodes" : "Details"}
                  </Menu.Item>
                  <Menu.Item
                    className="menu-item"
                    onSelect={() => change(item, true)}
                  >
                    <Eye size={17} /> Mark as watched
                  </Menu.Item>
                  {!item.next_up && (
                    <Menu.Item
                      className="menu-item"
                      onSelect={() => change(item, false)}
                    >
                      <X size={17} /> Remove from this row
                    </Menu.Item>
                  )}
                </Menu.Content>
              </Menu.Portal>
            </Menu.Root>
          </div>
        );
      })}
    </ScrollRow>
  );
}
const GAP = 14;
export function VirtualLibrary({
  items,
  onOpen,
}: {
  items: Title[];
  onOpen: (item: Title) => void;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState({ width: 1200, top: 0 });
  useLayoutEffect(() => {
    const node = grid.current;
    if (!node) return;
    const update = () =>
      setLayout({
        width: node.clientWidth,
        top: node.getBoundingClientRect().top + window.scrollY,
      });
    // The parent is the library section, which holds the band and toolbar above the grid.
    const observer = new ResizeObserver(update);
    observer.observe(node);
    if (node.parentElement) observer.observe(node.parentElement);
    window.addEventListener("resize", update);
    update();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [items.length]);
  const columns = Math.max(
    2,
    Math.floor((layout.width + GAP) / (layout.width < 600 ? 150 : 200)),
  );
  const cardWidth = (layout.width - (columns - 1) * GAP) / columns;
  const rowHeight = cardWidth * 1.5 + 88;
  const virtual = useWindowVirtualizer({
    count: Math.ceil(items.length / columns),
    estimateSize: () => rowHeight,
    overscan: 3,
    scrollMargin: layout.top,
    getItemKey: (row) => items[row * columns]?.id || row,
  });
  useEffect(() => virtual.measure(), [virtual, rowHeight, columns]);
  return (
    <div
      ref={grid}
      className="virtual-grid"
      data-testid="virtual-grid"
      data-total={items.length}
      style={{ height: virtual.getTotalSize() }}
    >
      {virtual.getVirtualItems().map((row) => (
        <div
          key={row.key}
          className="virtual-row"
          data-index={row.index}
          style={{
            height: rowHeight,
            transform: `translateY(${row.start - layout.top}px)`,
            gridTemplateColumns: `repeat(${columns},minmax(0,1fr))`,
            gap: GAP,
          }}
        >
          {items
            .slice(row.index * columns, (row.index + 1) * columns)
            .map((item) => (
              <TitleCard key={item.id} item={item} onOpen={onOpen} />
            ))}
        </div>
      ))}
      {!items.length && (
        <Empty title="No titles found">
          Try another search, or choose a different library view.
        </Empty>
      )}
    </div>
  );
}
