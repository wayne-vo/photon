declare module "libqp" {
  export function decode(input: string | Buffer): Buffer;
  export function encode(input: string | Buffer): string;
}
