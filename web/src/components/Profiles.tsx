import { card } from "./shared";
import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useState } from "react";
import { Check, Trash2, X } from "lucide-react";
import { api, message } from "../api";
import type { Profile, Title } from "../types";
import { idPath } from "../types";

/** The chosen picture, or the first letter of the name. */
export function ProfileFace({ profile }: { profile?: Profile }) {
  const [broken, setBroken] = useState("");
  const picture = profile?.picture;
  return picture && picture !== broken ? (
    <img
      className="profile-face"
      src={picture}
      alt=""
      draggable={false}
      onError={() => setBroken(picture)}
    />
  ) : (
    <>{profile?.name.slice(0, 1).toUpperCase()}</>
  );
}

/** Drawn for Kodiac; the files are in public/avatars. */
const avatars = [
  "kodiak",
  "fox",
  "cat",
  "panda",
  "penguin",
  "owl",
  "koala",
  "frog",
  "dragon",
  "unicorn",
  "hero",
  "ninja",
  "pirate",
  "wizard",
  "vampire",
  "detective",
  "astronaut",
  "alien",
  "robot",
  "monster",
  "ghost",
  "popcorn",
];
const CHOICES = 24;
const mixed = <T,>(items: T[]) =>
  items
    .map((item) => [Math.random(), item] as const)
    .sort((a, b) => a[0] - b[0])
    .map(([, item]) => item);

/** Create a profile, or change the name and picture of one. */
export function ProfileDialog({
  open,
  profile,
  titles,
  onClose,
  onSaved,
  onDeleted,
}: {
  open: boolean;
  /** Without one the dialog creates a new profile. */
  profile: Profile | null;
  titles: Title[];
  onClose: () => void;
  onSaved: (profile: Profile) => Promise<void> | void;
  onDeleted: (profile: Profile) => Promise<void> | void;
}) {
  const [picture, setPicture] = useState("");
  const [choices, setChoices] = useState<Title[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ready = titles.length > 0;
  useEffect(() => {
    if (!open) return;
    setPicture(profile?.picture || "");
    setError("");
    setChoices(mixed(titles.filter((t) => t.poster_url)).slice(0, CHOICES));
  }, [open, profile?.id, ready]);
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  const known =
    picture.startsWith("/avatars/") ||
    choices.some((t) => t.poster_url === picture);
  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay" />
        <Dialog.Content className="profile-dialog is-editor glass">
          <Dialog.Close
            className="sheet-close icon-button"
            aria-label="Close profile dialog"
          >
            <X size={20} />
          </Dialog.Close>
          <Dialog.Title>
            {profile ? "Edit profile" : "Add profile"}
          </Dialog.Title>
          <Dialog.Description>
            Profiles keep watch progress separate within this account.
          </Dialog.Description>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const name = new FormData(event.currentTarget).get("name");
              void run(async () => {
                const saved = await api<Profile>(
                  profile
                    ? `/api/v1/profiles/${idPath(profile.id)}`
                    : "/api/v1/profiles",
                  {
                    method: profile ? "PATCH" : "POST",
                    body: JSON.stringify({ name, picture }),
                  },
                );
                await onSaved(saved);
              });
            }}
          >
            <label>
              Profile name
              <input
                name="name"
                key={profile?.id || "new"}
                defaultValue={profile?.name}
                placeholder="e.g. Guests"
                maxLength={80}
                required
                autoComplete="off"
              />
            </label>
            <fieldset className="profile-pictures">
              <legend>Characters</legend>
              <div>
                <button
                  type="button"
                  className="no-picture"
                  aria-label="First letter of the name"
                  aria-pressed={!picture}
                  onClick={() => setPicture("")}
                >
                  Aa
                </button>
                {avatars.map((name) => {
                  const src = `/avatars/${name}.svg`;
                  return (
                    <button
                      type="button"
                      key={name}
                      aria-label={name[0].toUpperCase() + name.slice(1)}
                      aria-pressed={picture === src}
                      onClick={() => setPicture(src)}
                    >
                      <img className="profile-face" src={src} alt="" />
                      {picture === src && <Check size={20} />}
                    </button>
                  );
                })}
              </div>
            </fieldset>
            {choices.length > 0 && (
              <fieldset className="profile-pictures">
                <legend>Picture from your library</legend>
                <div>
                  {picture && !known && (
                    <button
                      type="button"
                      aria-label="Current picture"
                      aria-pressed
                    >
                      <img className="profile-face" src={picture} alt="" />
                    </button>
                  )}
                  {choices.map((title) => (
                    <button
                      type="button"
                      key={title.id}
                      aria-label={title.title}
                      title={title.title}
                      aria-pressed={picture === title.poster_url}
                      onClick={() => setPicture(title.poster_url!)}
                    >
                      <img
                        className="profile-face"
                        src={card(title.poster_url)!}
                        alt=""
                      />
                      {picture === title.poster_url && <Check size={20} />}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="text-button"
                  onClick={() =>
                    setChoices(
                      mixed(titles.filter((t) => t.poster_url)).slice(
                        0,
                        CHOICES,
                      ),
                    )
                  }
                >
                  Show other pictures
                </button>
              </fieldset>
            )}
            {error && (
              <p className="inline-error" role="alert">
                {error}
              </p>
            )}
            <div className="profile-dialog-actions">
              <button className="primary-button" disabled={busy}>
                {profile
                  ? "Save profile"
                  : busy
                    ? "Creating…"
                    : "Create profile"}
              </button>
              {profile && !profile.is_default && (
                <button
                  type="button"
                  className="text-button"
                  disabled={busy}
                  onClick={() => {
                    if (
                      !window.confirm(
                        `Delete ${profile.name}? Its progress, list and ratings are removed for good.`,
                      )
                    )
                      return;
                    void run(async () => {
                      await api(`/api/v1/profiles/${idPath(profile.id)}`, {
                        method: "DELETE",
                      });
                      await onDeleted(profile);
                    });
                  }}
                >
                  <Trash2 size={16} /> Delete profile
                </button>
              )}
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
