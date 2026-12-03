import { describe, expect, it } from 'vitest';
import { openMemoryDb } from '../db/testing/memoryDb';
import { getRow } from '../db/sql';
import { createSecurity } from './securities';
import { convertPriceUnit, editSecurity } from './securityEdit';

describe('convertPriceUnit', () => {
  it('converts shekels and agorot', () => {
    expect(convertPriceUnit(61.2, 'ILS', 'ILA')).toBe(6120);
    expect(convertPriceUnit(6120, 'ILA', 'ILS')).toBe(61.2);
    expect(convertPriceUnit(10, 'USD', 'ILS')).toBeNull();
  });
});

describe('editSecurity', () => {
  const draft = { name: 'Teva', ticker: 'TEVA', exchange: 'TASE' as const, currency: 'ILS' as const, securityType: 'STOCK' as const };

  it('converts the stored price when the unit changes ILS → ILA', async () => {
    const env = { db: await openMemoryDb() };
    const id = await createSecurity(env, draft, { manualPrice: 61.2 });
    await editSecurity(env, id, { ...draft, currency: 'ILA' }, null);
    const row = await getRow(env.db, 'securities', id);
    expect(row?.currency).toBe('ILA');
    expect(row?.current_price).toBe(6120);
  });

  it('saves nothing when the price is rejected', async () => {
    const env = { db: await openMemoryDb() };
    const id = await createSecurity(env, draft, { manualPrice: 61.2 });
    await expect(editSecurity(env, id, { ...draft, name: 'Changed' }, 0)).rejects.toThrow();
    const row = await getRow(env.db, 'securities', id);
    expect(row?.name).toBe('Teva');
  });
});
