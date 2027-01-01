import { useRef } from "react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { Check, ChevronDown } from "lucide-react";

/** One choice from a short list, drawn like the rest of Kodiac instead of like Windows. */
export function Select<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
  className = "",
}: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
  disabled?: boolean;
  className?: string;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const text = options.find(([id]) => id === value)?.[1] ?? value;
  return (
    <Menu.Root>
      <Menu.Trigger asChild disabled={disabled}>
        <button
          ref={trigger}
          type="button"
          className={`select ${className}`}
          aria-label={`${label}: ${text}`}
        >
          <span>{text}</span>
          <ChevronDown size={17} />
        </button>
      </Menu.Trigger>
      {/* Fullscreen shows only the player's own subtree. */}
      <Menu.Portal container={trigger.current?.closest<HTMLElement>(".player")}>
        <Menu.Content
          className="menu select-menu"
          sideOffset={6}
          align="end"
          collisionPadding={12}
          aria-label={label}
        >
          <Menu.RadioGroup
            value={value}
            onValueChange={(next) => onChange(next as T)}
          >
            {options.map(([id, name]) => (
              <Menu.RadioItem key={id} value={id} className="menu-item">
                <span>{name}</span>
                <Menu.ItemIndicator>
                  <Check size={17} />
                </Menu.ItemIndicator>
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
