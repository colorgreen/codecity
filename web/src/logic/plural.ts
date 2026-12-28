// Polish plural forms (1 / 2-4 / 5+, with 12-14 as "many"), shared by the pure logic modules.

export function plural(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10, m100 = n % 100;
  if (n === 1) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}

/** "6 historyjek": the number with its form. */
export const count = (n: number, one: string, few: string, many: string): string => `${n} ${plural(n, one, few, many)}`;
