import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
// Built by `npm run build:widgets` (scripts/build-widgets.ts): one
// self-contained HTML file per widget, React and all, with no outside requests.
// Vite imports .html files as text, so the page ships inside the Worker:
// no Assets binding, no extra fetch, and the page can't drift from the code.
import mockPaperHtml from "../../dist/widgets/mock-paper.html";
import practiceHtml from "../../dist/widgets/practice.html";
import progressHtml from "../../dist/widgets/progress.html";
import sloCardHtml from "../../dist/widgets/slo-card.html";

// The ui:// address a tool names in _meta.ui.resourceUri. The host fetches the
// page with resources/read and shows it in a sandboxed iframe. The version
// changes when the page changes in a way old hosts' caches must not keep.
export const PROGRESS_URI = "ui://slate/progress-v2.html";
export const SLO_CARD_URI = "ui://slate/slo-card-v2.html";
// Apps keep a connector's old tool list, even after reconnecting, and go on asking
// for the page by its old address. So an address in use is never taken away.
export const OLD_SLO_CARD_URI = "ui://slate/slo-card-v1.html";
export const PRACTICE_URI = "ui://slate/practice-v1.html";
export const MOCK_PAPER_URI = "ui://slate/mock-paper-v1.html";

// Every widget page is the same static file for everyone: it holds no
// data at all. Data reaches it only through tool results, and every tool call
// (including the ones the page makes itself) goes through the caller's token
// and resolveTenant, like any other call.
// Deny-all: the page loads nothing from outside. Its scripts, styles and fonts
// are inlined, and it gets data only from tool calls. Hosts read this from the
// resources/read item (and from resources/list as a fallback), so it goes on both.
const WIDGET_META = {
  ui: {
    csp: { connectDomains: [], resourceDomains: [] },
    prefersBorder: true,
  },
};

type Widget = { name: string; description: string; uri: string; html: string };

const WIDGETS: Widget[] = [
  {
    name: "SLO card",
    description: "For learning one syllabus point: what its command word asks for, the book passages with their pages, and any structures drawn.",
    uri: SLO_CARD_URI,
    html: sloCardHtml,
  },
  {
    name: "SLO card (earlier address)",
    description: "The same page as the SLO card, for apps that still hold its earlier address.",
    uri: OLD_SLO_CARD_URI,
    html: sloCardHtml,
  },
  {
    name: "Practice card",
    description: "For practising one question: the question, a place to answer it, and the marks point by point once it is marked.",
    uri: PRACTICE_URI,
    html: practiceHtml,
  },
  {
    name: "Mock paper",
    description: "For sitting a timed paper: its sections, a countdown, and at the end the score with the weak SLOs.",
    uri: MOCK_PAPER_URI,
    html: mockPaperHtml,
  },
  {
    name: "Progress",
    description: "For looking back or planning ahead: the signed-in person's own marks for each SLO, weakest first, or their week-by-week revision plan.",
    uri: PROGRESS_URI,
    html: progressHtml,
  },
];

export function registerWidgetResources(server: McpServer): void {
  for (const widget of WIDGETS) {
    registerAppResource(
      server,
      widget.name,
      widget.uri,
      { description: widget.description, mimeType: RESOURCE_MIME_TYPE, _meta: WIDGET_META },
      async () => ({
        contents: [{ uri: widget.uri, mimeType: RESOURCE_MIME_TYPE, text: widget.html, _meta: WIDGET_META }],
      }),
    );
  }
}
