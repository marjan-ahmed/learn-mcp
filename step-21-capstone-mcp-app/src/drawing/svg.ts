// What Slate asks of an icon file before a student sees it. The same rules run when
// the lists are built (scripts/) and again when the Worker fetches one.

export const COMMIT = "30f1dd71314bf99d22668318769e5f91834660ee";
export const RAW = `https://raw.githubusercontent.com/duerrsimon/bioicons/${COMMIT}/static/icons/`;
export const MAX_BYTES = 300_000;

// CC BY-SA is left out: it would put its own terms on a drawing.
export const LICENCES: Record<string, string> = { "cc-0": "CC0", mit: "MIT", bsd: "BSD", "cc-by-3.0": "CC BY 3.0", "cc-by-4.0": "CC BY 4.0" };

// A file's address. Its folders are its licence, subject and author.
export const urlOf = (path: string) => RAW + path.split("/").map(encodeURIComponent).join("/");

// Drops what an editor left behind. The shapes themselves are not touched.
export const clean = (svg: string) =>
  svg
    .replace(/<\?xml[\s\S]*?\?>|<!DOCTYPE[^>[]*(\[[\s\S]*?\])?[^>]*>|<!--[\s\S]*?-->/g, "")
    .replace(/<(inkscape:[\w-]+|sodipodi:[\w-]+|color-profile)\b[^>]*\/>|<(metadata|sodipodi:namedview|title|desc|color-profile)\b[\s\S]*?<\/\2>/g, "")
    .replace(/\s(inkscape|sodipodi):[\w-]+="[^"]*"/g, "")
    .replace(/(\d\.\d{3})\d+/g, "$1")
    .replace(/>\s+</g, "><")
    .trim();

const UNSAFE = /<script|<foreignObject|<iframe|<image|<!ENTITY|<style[^>]*>[^<]*@import|\son\w+\s*=|javascript:|(?:href|src)\s*=\s*["'](?!#)|url\(\s*["']?(?!#)/i;

// The part that could act or load something, or undefined when there is none.
export function unsafe(svg: string): string | undefined {
  const at = UNSAFE.exec(svg);
  return at ? svg.slice(at.index, at.index + 60) : undefined;
}

// An image needs a viewBox to scale, so one is made from the size when it has none.
export function withViewBox(svg: string): string {
  if (/<svg[^>]*\sviewBox=/.test(svg)) return svg;
  const side = (name: string) => new RegExp(`<svg[^>]*\\s${name}="([\\d.]+)`).exec(svg)?.[1];
  return svg.replace("<svg", `<svg viewBox="0 0 ${side("width")} ${side("height")}"`);
}

export function ratioOf(svg: string): number {
  const [, , w, h] = (/<svg[^>]*\sviewBox=["']([^"']+)["']/.exec(svg)?.[1] ?? "").trim().split(/[\s,]+/).map(Number);
  return Number((w! / h!).toPrecision(3));
}
export const goodRatio = (ratio: number) => ratio > 0.03 && ratio < 20;
