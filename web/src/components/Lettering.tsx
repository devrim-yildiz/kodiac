import { useState } from "react";
import { useTitles } from "../titles";
import type { Title } from "../types";
import { idPath } from "../types";

/** Black lettering would vanish on the dark page; a tiny copy tells how bright it is. */
function isDark(image: HTMLImageElement) {
  const canvas = document.createElement("canvas");
  canvas.width = 48;
  canvas.height = 24;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return false;
  context.drawImage(image, 0, 0, 48, 24);
  const { data } = context.getImageData(0, 0, 48, 24);
  let light = 0;
  let weight = 0;
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3];
    light += alpha * (0.3 * data[i] + 0.59 * data[i + 1] + 0.11 * data[i + 2]);
    weight += alpha;
  }
  return weight > 0 && light / weight < 60;
}
/** The title as the film itself writes it, or as plain text. */
export function Lettering({ item }: { item: Title }) {
  const id = item.show_id || item.id;
  const known = useTitles((s) => s.logos.has(id));
  const [broken, setBroken] = useState("");
  if (!known || broken === id) return <>{item.title}</>;
  return (
    <img
      key={id}
      className="lettering"
      src={`/api/v1/logos/${idPath(id)}`}
      alt={item.title}
      draggable={false}
      onLoad={(e) =>
        e.currentTarget.classList.toggle("is-dark", isDark(e.currentTarget))
      }
      onError={() => setBroken(id)}
    />
  );
}
