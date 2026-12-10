// Wrangler (and the Vitest pool, which reads the same config) loads .md files
// as text modules, like .html files: the default export is the file's contents.
declare module "*.md" {
  const markdown: string;
  export default markdown;
}
