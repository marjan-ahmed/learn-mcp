import type { ReactNode } from "react";

// One line of status in place of content: loading, an error in the tool's own
// words, an empty result, or a plain note. Every widget uses this for the
// states that aren't data, so they read the same everywhere.
export type NoticeProps = {
  kind: "loading" | "error" | "empty" | "note";
  children: ReactNode;
  // Inside a panel (no padding of its own) or a whole page (padded).
  inline?: boolean;
};

export function Notice({ kind, children, inline = false }: NoticeProps) {
  // Loading is announced politely; an error interrupts.
  const role = kind === "loading" ? "status" : kind === "error" ? "alert" : undefined;
  return (
    <p className={`sr-notice sr-notice--${kind}${inline ? " sr-notice--inline" : ""}`} role={role}>
      {children}
    </p>
  );
}
