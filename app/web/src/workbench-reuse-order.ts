export interface StationReuseOrder {
  id: string;
  cycleNo: number;
  sequence: number;
}

export function orderStationReuse<T extends StationReuseOrder>(
  items: readonly T[],
  lastUsedId: string | null,
): T[] {
  const ordered = [...items].sort((a, b) =>
    a.cycleNo - b.cycleNo || a.sequence - b.sequence || a.id.localeCompare(b.id));
  const lastUsedIndex = ordered.findIndex((item) => item.id === lastUsedId);
  if (lastUsedIndex < 0) return ordered;
  return [...ordered.slice(lastUsedIndex + 1), ...ordered.slice(0, lastUsedIndex + 1)];
}
