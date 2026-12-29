import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import type { App, McpUiHostContext } from "@modelcontextprotocol/ext-apps";
import { useEffect, useState } from "react";

// The text and structured data a tool returned, as the host hands it over.
export type ToolResult = Parameters<NonNullable<App["ontoolresult"]>>[0];
export type ToolInput = Parameters<NonNullable<App["ontoolinput"]>>[0];

export type SlateApp = {
  app: App | null;
  connectError: Error | null;
  // The arguments the model called the tool with (arrives first).
  input: ToolInput | null;
  // The same arguments while the model is still writing them, in an app that
  // streams them. The last item may be cut short.
  writing: ToolInput | null;
  // The tool's result (arrives when the call finishes).
  result: ToolResult | null;
  // The host cancelled the call (the user stopped it, for example).
  cancelled: boolean;
  hostContext: McpUiHostContext | undefined;
};

// One connection to the host for a widget, using only the standard MCP Apps
// API (@modelcontextprotocol/ext-apps): nothing Claude-only or ChatGPT-only.
// It also applies the host's colours and fonts and follows its light or dark
// theme, so each widget only has to draw itself.
export function useSlateApp(name: string): SlateApp {
  const [input, setInput] = useState<ToolInput | null>(null);
  const [writing, setWriting] = useState<ToolInput | null>(null);
  const [result, setResult] = useState<ToolResult | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const [hostContext, setHostContext] = useState<McpUiHostContext | undefined>(undefined);

  const { app, error } = useApp({
    appInfo: { name, version: "1.0.0" },
    capabilities: {},
    // The iframe grows and shrinks with the table, so the chat never shows a
    // scrollbar inside a scrollbar.
    autoResize: true,
    // Handlers go on before connecting, so the first result can't be missed.
    onAppCreated: (created) => {
      created.ontoolinput = (params) => setInput(params);
      created.ontoolinputpartial = (params) => setWriting(params);
      created.ontoolresult = (params) => setResult(params);
      created.ontoolcancelled = () => setCancelled(true);
      created.onhostcontextchanged = (params) => setHostContext((prev) => ({ ...prev, ...params }));
    },
  });

  // Once connected, read what the host told us at start-up.
  useEffect(() => {
    if (app) setHostContext(app.getHostContext());
  }, [app]);

  // Host CSS variables and fonts onto <html> (see shared/base.css).
  useHostStyles(app, app?.getHostContext());

  // Our fallback palette switches on this attribute.
  const theme = hostContext?.theme;
  useEffect(() => {
    if (theme) document.documentElement.dataset.theme = theme;
  }, [theme]);

  return { app, connectError: error, input, writing, result, cancelled, hostContext };
}
