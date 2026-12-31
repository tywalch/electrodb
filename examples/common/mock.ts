/* istanbul ignore file */
import { faker } from "@faker-js/faker";

export function flipCoin() {
  return !!faker.number.int({ min: 0, max: 1 });
}

export function createItems<T>(count: number, factory: () => T): T[] {
  return new Array(count).fill({}).map(() => factory());
}

export function uniqueItems<T extends Record<string, any>>(
  arr: T[],
  ...uniqueIdentifers: Array<keyof T>
): T[];
export function uniqueItems<T>(arr: T[]): T[];
export function uniqueItems<T>(
  arr: T[],
  ...uniqueIdentifiers: Array<keyof T>
): T[] {
  const seen = new Set<any>();
  const results: T[] = [];
  for (const item of arr) {
    // items are unique by the values of the identifiers provided, or by the
    // item itself when no identifiers are provided
    let id: unknown = item;

    if (uniqueIdentifiers.length && item && typeof item === "object") {
      id = uniqueIdentifiers
        .map((identifier) => String(item[identifier]))
        .join("#");
    }

    if (!seen.has(id)) {
      seen.add(id);
      results.push(item);
    }
  }

  return results;
}
