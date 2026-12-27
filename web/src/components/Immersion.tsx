import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Clapperboard, X } from "lucide-react";
import { aborted, api } from "../api";
import type { Title } from "../types";
import { formatTime, idPath } from "../types";

export interface Experience {
  trailer_url: string | null;
  trailer_key: string | null;
  chapters: {
    start_time: string;
    end_time: string;
    tags?: { title?: string };
  }[];
  next_episode: Title | null;
  people: { name: string; role: string; photo?: boolean }[];
}
export function useExperience(id: string) {
  const [experience, setExperience] = useState<Experience | null>(null);
  useEffect(() => {
    const a = new AbortController();
    setExperience(null);
    api<Experience>(`/api/v1/items/${idPath(id)}/experience`, {
      signal: a.signal,
    })
      .then(setExperience)
      .catch((error) => {
        if (!aborted(error)) setExperience({} as Experience);
      });
    return () => a.abort();
  }, [id]);
  return experience;
}
/** Local trailer files play from the library; the others open in YouTube's private player. */
export function TrailerButton({
  title,
  experience,
}: {
  title: string;
  experience: Experience | null;
}) {
  const [open, setOpen] = useState(false);
  const key = experience?.trailer_key;
  if (!experience?.trailer_url && !(key && /^[\w-]{6,20}$/.test(key)))
    return null;
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <button className="glass-button">
          <Clapperboard size={18} /> Trailer
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay trailer-overlay" />
        <Dialog.Content className="trailer-dialog" aria-describedby={undefined}>
          <Dialog.Title className="sr-only">Trailer for {title}</Dialog.Title>
          <Dialog.Close
            className="sheet-close icon-button glass"
            aria-label="Close trailer"
          >
            <X size={21} />
          </Dialog.Close>
          {experience.trailer_url ? (
            <video src={experience.trailer_url} controls autoPlay playsInline />
          ) : (
            <iframe
              title={`Trailer for ${title}`}
              src={`https://www.youtube-nocookie.com/embed/${key}?autoplay=1&rel=0`}
              // YouTube refuses embeds that hide where they are embedded.
              referrerPolicy="strict-origin-when-cross-origin"
              allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
              allowFullScreen
            />
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
const roles: Record<string, string> = {
  actor: "Cast",
  director: "Director",
  writer: "Writer",
};
/** Names lead to everything else that person has in the library. */
export function People({
  people,
  onPerson,
}: {
  people: Experience["people"];
  onPerson: (name: string) => void;
}) {
  if (!people.length) return null;
  const cast = people.filter((p) => p.role.toLowerCase() === "actor");
  const faces = cast.filter((p) => p.photo).length >= 4;
  const groups = new Map<string, string[]>();
  for (const p of people) {
    if (faces && cast.includes(p)) continue;
    const role = roles[p.role.toLowerCase()] || p.role;
    groups.set(role, [...(groups.get(role) || []), p.name]);
  }
  return (
    <>
      {faces && (
        <section className="cast" aria-label="Cast">
          <h3>Cast</h3>
          <div>
            {cast.slice(0, 14).map((p) => (
              <button key={p.name} onClick={() => onPerson(p.name)}>
                {p.photo ? (
                  <img
                    src={`/api/v1/people/${encodeURIComponent(p.name)}/photo`}
                    alt=""
                    loading="lazy"
                    draggable={false}
                  />
                ) : (
                  <span aria-hidden="true">{p.name.slice(0, 1)}</span>
                )}
                {p.name}
              </button>
            ))}
          </div>
        </section>
      )}
      <dl className="people">
        {[...groups].map(([role, names]) => (
          <div key={role}>
            <dt>{role}</dt>
            <dd>
              {names.slice(0, 12).map((name) => (
                <button key={name} onClick={() => onPerson(name)}>
                  {name}
                </button>
              ))}
            </dd>
          </div>
        ))}
      </dl>
    </>
  );
}
/** Start a film at one of its own chapters. */
export function Scenes({
  id,
  chapters,
  onStart,
}: {
  id: string;
  chapters: Experience["chapters"];
  onStart: (seconds: number) => void;
}) {
  if (chapters.length < 3) return null;
  return (
    <section className="scenes">
      <h3>Scenes</h3>
      <div>
        {chapters.slice(0, 40).map((c, n) => {
          const start = Number(c.start_time);
          return (
            <button key={start} onClick={() => onStart(start)}>
              <span className="scene-frame">
                <img
                  loading="lazy"
                  alt=""
                  // A little into the chapter: the first picture is often black.
                  src={`/api/v1/items/${idPath(id)}/frame?t=${Math.round(start + 20)}`}
                  onError={(e) => {
                    e.currentTarget.style.visibility = "hidden";
                  }}
                />
                <small>{formatTime(start)}</small>
              </span>
              {c.tags?.title || `Scene ${n + 1}`}
            </button>
          );
        })}
      </div>
    </section>
  );
}
