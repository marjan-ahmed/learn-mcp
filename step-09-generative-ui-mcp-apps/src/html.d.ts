// Wrangler (and the Vitest pool, which reads the same config) loads .html files
// as text modules: the default export is the file's contents as a string.
declare module "*.html" {
  const html: string;
  export default html;
}
