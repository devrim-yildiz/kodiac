import { useEffect, useState } from "react";
import { ArrowLeft, LoaderCircle } from "lucide-react";
import { api } from "../api";

/** For a television: show a code and wait until somebody who is signed in confirms it. */
export function CodeLogin({
  onBack,
  onEnter,
}: {
  onBack: () => void;
  onEnter: () => void;
}) {
  const [code, setCode] = useState("");
  const [failed, setFailed] = useState(false);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let timer = 0;
    let over = false;
    setFailed(false);
    const poll = async (secret: string, misses = 0) => {
      try {
        const answer = await api<{ waiting?: boolean }>("/api/v1/login/code", {
          method: "POST",
          body: JSON.stringify({ secret }),
        });
        if (over) return;
        if (!answer.waiting) return onEnter();
        misses = 0;
      } catch {
        // A code lives ten minutes; after that a new one takes its place.
        if (over) return;
        if (misses > 2) return setRound((n) => n + 1);
        misses++;
      }
      timer = window.setTimeout(() => void poll(secret, misses), 2000);
    };
    api<{ Code: string; Secret: string }>("/QuickConnect/Initiate", {
      method: "POST",
      headers: {
        "X-Emby-Authorization":
          'MediaBrowser Client="Kodiac", Device="The browser"',
      },
    })
      .then((wish) => {
        if (over) return;
        setCode(wish.Code);
        void poll(wish.Secret);
      })
      .catch(() => {
        if (!over) setFailed(true);
      });
    return () => {
      over = true;
      clearTimeout(timer);
    };
  }, [round]);
  return (
    <div className="login-card code-login">
      <h1>Sign in with a code</h1>
      <p>
        On a phone or computer where you are signed in, open Settings, then
        Account, and type this code under Sign in on a TV.
      </p>
      {failed ? (
        <p role="alert" className="inline-error">
          No code right now.{" "}
          <button className="link" onClick={() => setRound((n) => n + 1)}>
            Try again
          </button>
        </p>
      ) : code ? (
        <output aria-label={`Code ${[...code].join(" ")}`}>
          <span>{code.slice(0, 3)}</span>
          <span>{code.slice(3)}</span>
        </output>
      ) : (
        <LoaderCircle className="spin" />
      )}
      <button className="glass-button" autoFocus onClick={onBack}>
        <ArrowLeft size={17} /> Use the password
      </button>
    </div>
  );
}
