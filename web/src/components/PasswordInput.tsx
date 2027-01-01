import { useState } from "react";
import type { ComponentProps } from "react";
import { Check, Eye, EyeOff } from "lucide-react";

/** A password field that can show what was typed. */
export function PasswordInput(props: ComponentProps<"input">) {
  const [shown, setShown] = useState(false);
  return (
    <span className="password-input">
      <input {...props} type={shown ? "text" : "password"} />
      <button
        type="button"
        aria-label={shown ? "Hide typed text" : "Show typed text"}
        aria-pressed={shown}
        onClick={() => setShown(!shown)}
      >
        {shown ? <EyeOff size={19} /> : <Eye size={19} />}
      </button>
    </span>
  );
}

/** What is still missing, ticked off while typing. */
export function PasswordRules({
  password,
  repeat,
}: {
  password: string;
  /** Without one the form has no second field. */
  repeat?: string;
}) {
  const long = [...password].length;
  const rules: [string, boolean][] = [
    [
      long >= 12
        ? "At least 12 characters"
        : `At least 12 characters${long ? `, ${12 - long} to go` : ""}`,
      long >= 12,
    ],
    ...(repeat === undefined
      ? []
      : [
          ["Both fields are the same", !!password && password === repeat] as [
            string,
            boolean,
          ],
        ]),
  ];
  return (
    <ul className="password-rules" aria-live="polite">
      {rules.map(([text, met]) => (
        <li key={text} data-met={met}>
          <span aria-hidden="true">{met && <Check size={12} />}</span>
          {text}
          <span className="sr-only">{met ? ", done" : ", missing"}</span>
        </li>
      ))}
    </ul>
  );
}
