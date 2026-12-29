// Vite (the build and the tests) loads a file imported with ?raw as text: the
// default export is the file's contents as a string.
declare module "*.md?raw" {
  const markdown: string;
  export default markdown;
}
declare module "*.json?raw" {
  const json: string;
  export default json;
}
declare module "*.txt?raw" {
  const text: string;
  export default text;
}
