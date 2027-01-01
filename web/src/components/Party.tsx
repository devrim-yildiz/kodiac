import * as Dialog from "@radix-ui/react-dialog";
import { useState } from "react";
import { Check, Copy, Share2, Users, X } from "lucide-react";
import { message } from "../api";
import { CHEERS, cheer, leaveParty, startParty, useParty } from "../party";

/** Opens the round's dialog; shows how many are watching. */
export function PartyButton() {
  const { code, names } = useParty();
  return (
    <button
      className={`icon-button party-button ${code ? "is-live" : ""}`}
      data-tip="Watch together"
      data-tip-side="below left"
      aria-label={
        code ? `Watching together: ${names.length} here` : "Watch together"
      }
      onClick={async () => {
        if (document.fullscreenElement)
          await document.exitFullscreen().catch(() => {});
        useParty.setState({ open: true });
      }}
    >
      <Users size={21} />
      {code && <span aria-hidden="true">{names.length}</span>}
    </button>
  );
}
/** What the others do, and the reactions, over the picture. */
export function PartyLayer({ controls }: { controls: boolean }) {
  const { code, note, cheers } = useParty();
  return (
    <>
      <div className="party-note" role="status">
        {note && <span key={note.id}>{note.text}</span>}
      </div>
      <div className="party-cheers" aria-hidden="true">
        {cheers.map((c) => (
          <span key={c.id} style={{ right: `${4 + c.x * 14}%` }}>
            {c.emoji}
            <small>{c.name}</small>
          </span>
        ))}
      </div>
      {code && controls && (
        <div className="party-bar" role="group" aria-label="Reactions">
          {CHEERS.map((emoji, n) => (
            <button key={emoji} aria-label={emoji} onClick={() => cheer(n)}>
              {emoji}
            </button>
          ))}
        </div>
      )}
    </>
  );
}
export function PartyDialog() {
  const { code, names, open } = useParty();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const link = `${location.origin}/#/party/${code}`;
  const copy = async (input: HTMLInputElement | null) => {
    // The clipboard needs a secure page; selecting the text works everywhere.
    input?.select();
    try {
      if (navigator.clipboard) await navigator.clipboard.writeText(link);
      else if (!document.execCommand("copy")) return;
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* The link stays selected. */
    }
  };
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(open) => {
        setError("");
        useParty.setState({ open });
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay over-player" />
        <Dialog.Content className="profile-dialog devices-dialog party-dialog glass over-player">
          <Dialog.Title>Watch together</Dialog.Title>
          <Dialog.Close className="sheet-close icon-button" aria-label="Close">
            <X size={19} />
          </Dialog.Close>
          <Dialog.Description>
            {code
              ? "Send this link. Whoever opens it sees the same moment as you, and pausing or jumping counts for everyone."
              : "Everyone watches on their own screen, at the same moment. They need an account on this server."}
          </Dialog.Description>
          {error && (
            <p role="alert" className="inline-error">
              {error}
            </p>
          )}
          {code ? (
            <>
              <div className="party-link">
                <input
                  id="party-link"
                  aria-label="Link to this round"
                  readOnly
                  value={link}
                  onFocus={(e) => e.currentTarget.select()}
                />
                <button
                  className="icon-button"
                  aria-label={copied ? "Copied" : "Copy link"}
                  title="Copy link"
                  onClick={() =>
                    void copy(
                      document.getElementById("party-link") as HTMLInputElement,
                    )
                  }
                >
                  {copied ? <Check size={20} /> : <Copy size={20} />}
                </button>
                {"share" in navigator && (
                  <button
                    className="icon-button"
                    aria-label="Share link"
                    onClick={() =>
                      void navigator
                        .share({ title: "Watch with me on Kodiac", url: link })
                        .catch(() => {})
                    }
                  >
                    <Share2 size={20} />
                  </button>
                )}
              </div>
              <h3>{names.length === 1 ? "Only you so far" : "Watching now"}</h3>
              <ul className="party-names">
                {names.map((name, n) => (
                  <li key={n}>
                    <span className="avatar avatar-small" aria-hidden="true">
                      {name.slice(0, 1).toUpperCase()}
                    </span>
                    {name}
                  </li>
                ))}
              </ul>
              <button
                className="secondary-button"
                onClick={() => leaveParty("You left the round.")}
              >
                Leave
              </button>
            </>
          ) : (
            <button
              className="primary-button"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                setError("");
                void startParty()
                  .catch((e) => setError(message(e)))
                  .finally(() => setBusy(false));
              }}
            >
              <Users size={18} /> Start
            </button>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
