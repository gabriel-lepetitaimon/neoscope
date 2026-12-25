export type NotFunction<T> = T extends Function ? never : T;

export function selectByKeys<T, K extends keyof T>(obj: T, keys: readonly K[]): T[K][] {
  return keys.map((key) => obj[key]);
}

export function arrayStartsWith<T>(arr: readonly T[], prefix: readonly T[]): boolean {
  if (prefix.length > arr.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (arr[i] !== prefix[i]) return false;
  }
  return true;
}
