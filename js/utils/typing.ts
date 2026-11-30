export type NotFunction<T> = T extends Function ? never : T;

export function selectByKeys<T, K extends keyof T>(obj: T, keys: readonly K[]): T[K][] {
  return keys.map((key) => obj[key]);
}
