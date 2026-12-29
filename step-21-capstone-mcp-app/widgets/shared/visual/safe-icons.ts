import type { Icon } from "./types";

// Only pictures held inside the message itself: an address would be a request to somewhere.
export function safeIcons(sent: unknown): Record<string, Icon> {
  const list = Object.entries((sent ?? {}) as Record<string, Icon>);
  return Object.fromEntries(list.filter(([, i]) => typeof i?.src === "string" && i.src.startsWith("data:image/svg+xml;base64,") && i.ratio > 0));
}
