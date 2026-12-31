declare module "@vercel/ncc" {
  interface NccAsset {
    source: string | Uint8Array;
  }
  interface NccResult {
    code: string;
    assets?: Record<string, NccAsset>;
  }
  function ncc(
    entry: string,
    options?: { minify?: boolean; sourceMap?: boolean; quiet?: boolean },
  ): Promise<NccResult>;
  export = ncc;
}
