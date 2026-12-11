// Each source scope binds four values (task, tenant, station, version).
export const SOURCE_SCOPE_BATCH_SIZE = 200;

// Plan items bind at most 25 columns; 80 rows stay below SQL Server's 2,100-parameter limit.
export const ENTITY_WRITE_BATCH_SIZE = 80;

export function splitIntoBatches<T>(items: readonly T[], batchSize: number): T[][] {
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new RangeError('batchSize must be a positive integer');
  }
  const batches: T[][] = [];
  for (let offset = 0; offset < items.length; offset += batchSize) {
    batches.push(items.slice(offset, offset + batchSize));
  }
  return batches;
}
