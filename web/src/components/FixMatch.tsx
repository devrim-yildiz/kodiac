import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Search } from "lucide-react";
import { api, message } from "../api";
import { useSession } from "../store";
import type { Title } from "../types";
import { idPath } from "../types";

interface Match {
  id: number;
  title: string;
  year?: string;
  overview?: string;
}
/** For administrators: say which film or series a file really is. */
export function FixMatch({
  item,
  label,
}: {
  item: Pick<Title, "id" | "kind" | "title">;
  label?: ReactNode;
}) {
  const admin = useSession((s) => s.user?.is_admin);
  const [q, setQ] = useState(item.title);
  const [found, setFound] = useState<Match[] | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  if (!admin) return null;
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setStatus("");
    try {
      await work();
    } catch (e) {
      setStatus(message(e));
    } finally {
      setBusy(false);
    }
  };
  const word = item.kind === "show" ? "series" : "film";
  return (
    <details className="collection-edit fix-match">
      <summary>{label ?? `Wrong ${word}?`}</summary>
      <p>Find the right one. Its pictures and texts replace the ones shown.</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            const query = new URLSearchParams({ q, kind: item.kind });
            const { items } = await api<{ items: Match[] }>(
              `/api/v1/match/search?${query}`,
            );
            setFound(items);
          });
        }}
      >
        <label>
          Title
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            maxLength={120}
            required
          />
        </label>
        <button className="secondary-button" disabled={busy || !q.trim()}>
          <Search size={16} /> Look up
        </button>
      </form>
      {found && !found.length && <p>Nothing found. Try fewer words.</p>}
      <ul>
        {found?.map((match) => (
          <li key={match.id}>
            <button
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const { title } = await api<{ title: string }>(
                    `/api/v1/match/${idPath(item.id)}`,
                    {
                      method: "PUT",
                      body: JSON.stringify({ tmdb_id: match.id }),
                    },
                  );
                  setFound(null);
                  setStatus(
                    `This is now ${title}. Pictures follow within a minute.`,
                  );
                  window.dispatchEvent(new Event("history-changed"));
                })
              }
            >
              <strong>
                {match.title} {match.year && <small>{match.year}</small>}
              </strong>
              <span>{match.overview || "No description."}</span>
            </button>
          </li>
        ))}
      </ul>
      <p role="status">{status}</p>
    </details>
  );
}

/** Everything Kodiac could not identify, to be put right in place. */
export function UnknownTitles() {
  const [items, setItems] = useState<
    (Pick<Title, "id" | "kind" | "title"> & { file?: string })[]
  >([]);
  useEffect(() => {
    const a = new AbortController();
    api<{ items: typeof items }>("/api/v1/match/unknown", { signal: a.signal })
      .then((r) => setItems(r.items))
      .catch(() => {});
    return () => a.abort();
  }, []);
  if (!items.length) return null;
  return (
    <>
      <h3>Not recognized</h3>
      <p className="settings-lede">
        No film or series with this name was found. Say what it is and it gets
        its pictures and texts.
      </p>
      <div className="settings-group unknown-titles">
        {items.map((item) => (
          <FixMatch
            key={item.id}
            item={item}
            label={
              <span>
                <strong>{item.title}</strong>
                <small>{item.file}</small>
              </span>
            }
          />
        ))}
      </div>
    </>
  );
}
