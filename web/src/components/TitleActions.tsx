import { useEffect } from "react";
import {
  Check,
  Eye,
  EyeOff,
  Heart,
  Plus,
  ThumbsDown,
  ThumbsUp,
} from "lucide-react";
import type { Title } from "../types";
import { useTitles, useTitleState } from "../titles";

const failed = () =>
  window.dispatchEvent(
    new CustomEvent("kodiac-notice", {
      detail: "That change could not be saved. Try again.",
    }),
  );
export function ListButton({
  item,
  label = false,
  className = "round-button",
}: {
  item: Title;
  label?: boolean;
  className?: string;
}) {
  const { listed } = useTitleState(item);
  const change = useTitles((s) => s.change);
  return (
    <button
      className={className}
      aria-pressed={listed}
      aria-label={
        listed
          ? `Remove ${item.title} from My List`
          : `Add ${item.title} to My List`
      }
      data-tip={listed ? "On My List" : "Add to My List"}
      onClick={() => void change(item, { listed: !listed }).catch(failed)}
    >
      <span key={String(listed)} className="pop-icon">
        {listed ? <Check size={20} /> : <Plus size={20} />}
      </span>
      {label && "My List"}
    </button>
  );
}
const reactions = [
  [-1, "Not for me", ThumbsDown],
  [1, "I like this", ThumbsUp],
  [2, "Love this", Heart],
] as const;
/** Three plain buttons; the chosen one is filled and a second press takes it back. */
export function Reactions({ item }: { item: Title }) {
  const { reaction } = useTitleState(item);
  const change = useTitles((s) => s.change);
  return (
    <div className="reactions" role="group" aria-label="Your opinion">
      {reactions.map(([value, text, Icon]) => (
        <button
          key={value}
          className="round-button"
          aria-pressed={reaction === value}
          aria-label={text}
          data-tip={reaction === value ? `${text} (undo)` : text}
          onClick={() =>
            void change(item, {
              reaction: reaction === value ? 0 : value,
            }).catch(failed)
          }
        >
          <span key={String(reaction === value)} className="pop-icon">
            <Icon
              size={19}
              fill={reaction === value ? "currentColor" : "none"}
            />
          </span>
        </button>
      ))}
    </div>
  );
}
export function WatchedButton({ item }: { item: Title }) {
  const { watched } = useTitleState(item);
  const mark = useTitles((s) => s.watched);
  const text = watched ? "Mark as unwatched" : "Mark as watched";
  return (
    <button
      className="round-button"
      aria-label={text}
      data-tip={text}
      aria-pressed={watched}
      onClick={() => void mark(item, !watched).catch(failed)}
    >
      <span key={String(watched)} className="pop-icon">
        {watched ? <EyeOff size={19} /> : <Eye size={19} />}
      </span>
    </button>
  );
}
/** What a chosen reaction does, in words. */
const effects: Record<number, string> = {
  [-1]: "Got it: less like this in your suggestions",
  1: "Noted: more like this in your suggestions",
  2: "A favourite: it shapes your suggestions most",
};
/** My List, reactions and watched state for a detail page. */
export function TitleActions({ item }: { item: Title }) {
  const load = useTitles((s) => s.load);
  const { reaction } = useTitleState(item);
  useEffect(() => load(item), [item.id, load]);
  return (
    <div className="title-actions">
      <ListButton item={item} />
      <Reactions item={item} />
      <WatchedButton item={item} />
      <p className="reaction-note" role="status">
        {effects[reaction]}
      </p>
    </div>
  );
}
