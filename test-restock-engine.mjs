import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { buildReport } = require('./restock-engine.js');

test('forecast preserves a recorded zero-usage weekday', () => {
  const product = {
    id: 'test-product', name: 'Test Product', type: 'Other', unit: 'cases', totalMinimum: 1,
    locations: [{ current: 0 }]
  };
  const reports = [
    { created: '2026-10-01T12:00:00.000Z', products: [product] },
    { created: '2026-10-05T12:00:00.000Z', usageFromPrevious: { 'test-product': 10 }, products: [product] },
    { created: '2026-10-08T12:00:00.000Z', usageFromPrevious: { 'test-product': 0 }, products: [product] }
  ];

  const result = buildReport({
    products: [product], reports, planningDays: 3,
    asOfDate: new Date('2026-10-07T12:00:00.000Z')
  });

  assert.equal(result.ok, true);
  assert.equal(result.items[0].averageUsePerDay, 5);
  assert.equal(result.items[0].target, 10);
  assert.equal(result.items[0].orderQuantity, 10);
});
