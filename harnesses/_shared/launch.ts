export function commandArgs(value: string | undefined, name: string): string[] | undefined {
  if (!value) return undefined;
  const args: unknown = JSON.parse(value);
  if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string')) throw new Error(`${name} must be a JSON string array`);
  return args;
}
