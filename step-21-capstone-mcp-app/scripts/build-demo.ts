// npm run build:demo
//
// Draws the website's demo with the same code that draws it on a student's card
// (widgets/shared/visual), so the site can't show a picture the product can't
// make. It reads src/site/demo/drawing.json, which is what draw_for_slo accepted
// on 29 December 2026, and writes one picture for each choice. Run it again only
// when that file or the drawing code changes.
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createServer } from "vite";
import type { Visual } from "../widgets/shared/visual/types.ts";

const root = resolve(import.meta.dirname, "..");
const folder = join(root, "src", "site", "demo");
const drawing = JSON.parse(await readFile(join(folder, "drawing.json"), "utf8")) as Visual;

const vite = await createServer({ root, configFile: false, appType: "custom", logLevel: "warn", server: { middlewareMode: true, hmr: false, watch: null } });
try {
  const { problems } = (await vite.ssrLoadModule("/widgets/shared/visual/check.ts")) as typeof import("../widgets/shared/visual/check.ts");
  const wrong = problems(drawing);
  if (wrong.length) throw new Error(`Slate would refuse this drawing: ${wrong.join(" ")}`);
  const { Picture } = (await vite.ssrLoadModule("/widgets/shared/visual/Picture.tsx")) as typeof import("../widgets/shared/visual/Picture.tsx");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const kind = drawing.controls![0]!;
  const pictures = kind.choices!.map((name, start) => {
    const html = renderToStaticMarkup(createElement(Picture, { visual: { ...drawing, controls: [{ ...kind, start }] }, icons: {} }));
    const svg = /<svg class="sr-plot"[\s\S]*?<\/svg>/.exec(html)?.[0];
    if (!svg) throw new Error("The picture has no drawing in it.");
    // Three pictures on one page, so each needs its own name for its clip.
    const id = /<clipPath id="([^"]+)-clip"/.exec(svg)![1]!;
    return { name, svg: svg.replaceAll(id, `demo${start}`) };
  });
  await writeFile(join(folder, "pictures.json"), `${JSON.stringify(pictures, null, 1)}\n`);
  console.log(`${pictures.length} pictures written to src/site/demo/pictures.json.`);
} finally {
  await vite.close();
}
