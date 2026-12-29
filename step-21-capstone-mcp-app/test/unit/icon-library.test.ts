import { afterEach, describe, expect, it, vi } from "vitest";
import { problems } from "../../widgets/shared/visual/check";
import type { Visual } from "../../widgets/shared/visual/types";
import { ICONS } from "../../src/drawing/icons";
import { allIconsFor, findInLibrary, library, ratiosFor } from "../../src/drawing/library";
import { COMMIT, LICENCES } from "../../src/drawing/svg";

// The icons Slate doesn't hold. Nothing here goes online: fetch is replaced.

const drawing = (...names: string[]): Visual => ({
  title: "Parts",
  try_this: "Tap each part.",
  scene: { x: [0, 34], y: [0, 23], shapes: names.map((icon, i) => ({ kind: "icon" as const, icon, x: 4 + i * 6, y: 11, w: 3, about: "A part." })) },
});
const [first] = [...library()].find(([, i]) => i.path.startsWith("cc-by") && i.ratio > 0.8 && i.ratio < 1.2)!;
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>';
const answer = (make: () => Response | Promise<Response>) => {
  const spy = vi.fn(async (_url: string, _init: RequestInit) => make());
  vi.stubGlobal("fetch", spy);
  return spy;
};
afterEach(() => vi.unstubAllGlobals());

describe("the icon library", () => {
  it("lists only plain addresses, allowed licences and names Slate doesn't already use", () => {
    expect(library().size).toBeGreaterThan(2000);
    for (const [name, { ratio, path }] of library()) {
      expect(Object.hasOwn(ICONS, name), name).toBe(false);
      expect(name).toMatch(/^[a-z0-9-]{1,40}$/);
      expect(ratio > 0.03 && ratio < 20, name).toBe(true);
      expect(path, name).toMatch(/^[^/]+\/[^/]+\/[^/]+\/[^/]+\.svg$/);
      expect(path.split("/"), name).not.toContain("..");
      expect(path, name).not.toMatch(/[?#\\]/);
      expect(LICENCES[path.split("/")[0]!], name).toBeDefined();
    }
  });

  it("is searched by name", () => {
    expect(findInLibrary("a mouse in a maze").every((i) => /mouse|maze/.test(i.name))).toBe(true);
    expect(findInLibrary("a mouse in a maze").length).toBeGreaterThan(0);
    expect(findInLibrary("completing the square root")).not.toContainEqual(expect.objectContaining({ name: "leaf" }));
  });

  it("fetches a listed icon from the one fixed commit, with its credit", async () => {
    const spy = answer(() => new Response(SVG));
    expect(problems(drawing(first), ratiosFor(drawing(first)))).toEqual([]);
    const icon = (await allIconsFor(drawing(first)))[first]!;
    expect(spy.mock.calls[0]![0]).toMatch(new RegExp(`^https://raw\\.githubusercontent\\.com/duerrsimon/bioicons/${COMMIT}/static/icons/cc-by`));
    expect(icon.src).toMatch(/^data:image\/svg\+xml;base64,[\w+/=]+$/);
    expect(icon.credit).toMatch(/\(CC BY [34]\.0\), from bioicons\.com$/);
  });

  it("never fetches a name that isn't listed, or an icon Slate holds", async () => {
    const spy = answer(() => new Response(SVG));
    const out = await allIconsFor(drawing("../../../etc/passwd", "https://example.com/a.svg", "constructor", "leaf"));
    expect(Object.keys(out)).toEqual(["leaf"]);
    expect(spy).not.toHaveBeenCalled();
    expect(problems(drawing("../../x"), ratiosFor(drawing("../../x"))).join()).toContain("no icon called ../../x");
  });

  it.each<[string, () => Response | Promise<Response>]>([
    ["missing", () => new Response("404: Not Found", { status: 404 })],
    ["moved", () => new Response(null, { status: 302, headers: { location: "https://example.com/" } })],
    ["too slow", () => Promise.reject(new DOMException("The operation timed out", "TimeoutError"))],
    ["too big", () => new Response(`<svg viewBox="0 0 1 1">${" ".repeat(300_001)}</svg>`)],
    ["a script", () => new Response('<svg viewBox="0 0 1 1"><script>alert(1)</script></svg>')],
    ["loading from outside", () => new Response('<svg viewBox="0 0 1 1"><use href="https://example.com/a.svg#b"/></svg>')],
    ["a web page", () => new Response("<html></html>")],
  ])("leaves out one that is %s, so the card shows a named box", async (_what, make) => {
    answer(make);
    expect(await allIconsFor(drawing(first))).toEqual({});
  });

  it("gives up on a slow one after three seconds", async () => {
    const spy = answer(() => new Response(SVG));
    const timeout = vi.spyOn(AbortSignal, "timeout");
    await allIconsFor(drawing(first));
    expect(timeout).toHaveBeenCalledWith(3000);
    expect(spy.mock.calls[0]![1].signal).toBeInstanceOf(AbortSignal);
  });

  it("fetches at most six for one drawing, and sends at most 600 KB of them", async () => {
    const names = [...library().keys()].slice(0, 9);
    const spy = answer(() => new Response(SVG));
    expect(Object.keys(await allIconsFor(drawing(...names)))).toHaveLength(6);
    expect(spy).toHaveBeenCalledTimes(6);
    answer(() => new Response(`<svg viewBox="0 0 1 1"><path d="${"M0 0".repeat(50_000)}"/></svg>`));
    expect(Object.keys(await allIconsFor(drawing(...names)))).toHaveLength(2);
  });
});
