import { useState } from "react";
import { LoaderCircle } from "lucide-react";
import type { Title } from "../types";
import { Lettering } from "./Lettering";

let last = { title: "", since: 0 };
/** The film's scene and lettering while it starts. The page draws it first, then the player. */
export function Curtain({ item }: { item: Title }) {
  const title = item.show_id || item.id;
  // The second curtain picks the movement up where the first one was.
  const [delay] = useState(() => {
    if (last.title !== title || Date.now() - last.since > 9000)
      last = { title, since: Date.now() };
    return last.since - Date.now();
  });
  return (
    <>
      {item.backdrop_url && (
        <img
          src={`${item.backdrop_url}?size=large`}
          alt=""
          style={{ animationDelay: `${delay}ms` }}
          onError={(e) => {
            e.currentTarget.style.visibility = "hidden";
          }}
        />
      )}
      <strong aria-hidden="true">
        <Lettering item={{ ...item, title: item.show_title || item.title }} />
      </strong>
      <LoaderCircle className="spin" size={40} strokeWidth={1.5} />
    </>
  );
}
