// Modules without their own types, used by the file viewer.
declare module "libheif-js/libheif-wasm/libheif-bundle.mjs" {
  const factory: () => unknown;
  export default factory;
}
declare module "mammoth/mammoth.browser.min.js" {
  const mammoth: {
    convertToHtml(input: { arrayBuffer: ArrayBuffer }, options?: Record<string, unknown>): Promise<{ value: string; messages: unknown[] }>;
  };
  export default mammoth;
}
