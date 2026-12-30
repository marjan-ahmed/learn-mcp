import { createHash } from "node:crypto";
import { ResourceNotFoundError, ResourceTemplate, type McpServer } from "@modelcontextprotocol/server";
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
// Built by `npm run build:widgets` (scripts/build-widgets.ts): one
// self-contained HTML file per widget, React and all, with no outside requests.
// Vite imports .html files as text, so the page ships inside the Worker:
// no Assets binding, no extra fetch, and the page can't drift from the code.
import livePaperHtml from "../../dist/widgets/live-paper.html";
import mockPaperHtml from "../../dist/widgets/mock-paper.html";
import practiceHtml from "../../dist/widgets/practice.html";
import progressHtml from "../../dist/widgets/progress.html";
import sloCardHtml from "../../dist/widgets/slo-card.html";
import visualHtml from "../../dist/widgets/visual.html";

// The ui:// address a tool names in _meta.ui.resourceUri. The host fetches the page
// with resources/read, then keeps it under that address: on 28 December 2026 Claude
// went on showing a page two deploys old, even after it had read the new tool list.
// So the address holds a stamp of the page's own bytes. When a page changes, so does
// its address, and nobody has to remember to do it.
const address = (page: string, html: string) => `ui://slate/${page}-${createHash("sha256").update(html).digest("hex").slice(0, 8)}.html`;

export const PROGRESS_URI = address("progress", progressHtml);
export const SLO_CARD_URI = address("slo-card", sloCardHtml);
export const PRACTICE_URI = address("practice", practiceHtml);
export const MOCK_PAPER_URI = address("mock-paper", mockPaperHtml);
export const LIVE_PAPER_URI = address("live-paper", livePaperHtml);
export const VISUAL_URI = address("visual", visualHtml);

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
    name: "Visual",
    description: "For seeing an idea and moving it: a graph, diagram, sum or flowchart the assistant wrote for this chat.",
    uri: VISUAL_URI,
    html: visualHtml,
  },
  {
    name: "Practice card",
    description: "For practising one question: the question, a place to answer it, and the marks point by point once it is marked.",
    uri: PRACTICE_URI,
    html: practiceHtml,
  },
  {
    name: "Test",
    description: "For sitting a short test or one part of a specimen exam that the assistant has just written: a countdown, then the marks and the reason for each answer.",
    uri: LIVE_PAPER_URI,
    html: livePaperHtml,
  },
  {
    name: "Specimen exam",
    description: "For sitting a timed paper: what the board asks most, its sections, a countdown, and at the end the score, the weak SLOs and which questions were the board's.",
    uri: MOCK_PAPER_URI,
    html: mockPaperHtml,
  },
  {
    name: "Progress",
    description: "For looking back or planning ahead: the signed-in person's own marks for each SLO, weakest first, their week-by-week revision plan, or the syllabus lines of a topic.",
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

  // Apps keep a connector's old tool list, even after reconnecting, and go on asking
  // for a page by its old address. So any address a page has had gets the page of today.
  server.registerResource(
    "Earlier card address",
    new ResourceTemplate("ui://slate/{page}", { list: undefined }),
    { description: "The current page of a card, for apps that still hold an earlier address of it.", mimeType: RESOURCE_MIME_TYPE },
    async (uri) => {
      const page = /^ui:\/\/slate\/([a-z-]+)-(?:v[1-9]\d*|[0-9a-f]{8})\.html$/.exec(uri.href)?.[1];
      const widget = WIDGETS.find((w) => w.uri.replace(/-[0-9a-f]{8}\.html$/, "") === `ui://slate/${page}`);
      if (!widget) throw new ResourceNotFoundError(uri.href);
      return { contents: [{ uri: uri.href, mimeType: RESOURCE_MIME_TYPE, text: widget.html, _meta: WIDGET_META }] };
    },
  );
}
