declare module "kuromoji/build/kuromoji.js" {
  const kuromoji: { builder(o: { dicPath: string }): { build(cb: (err: unknown, tk: any) => void): void } };
  export default kuromoji;
}
