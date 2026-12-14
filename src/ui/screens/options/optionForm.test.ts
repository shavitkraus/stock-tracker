import { describe, expect, it } from 'vitest';
import { mkOption } from '../../../test/helpers';
import { buildOptionDraft, closeDateBounds, closeDateIssue, closePreviewPl, initialOptionForm, optionPreview, type OptionFormState } from './optionForm';

const filled = (p: Partial<OptionFormState> = {}): OptionFormState => ({
  ...initialOptionForm(null, { accountId: 1, today: '2026-12-04', commission: 1.5 }),
  underlyingSecurityId: 3,
  expiryDate: '2026-12-18',
  strike: '76',
  delta: '-0.3',
  iv: '45',
  quantity: '2',
  openPrice: '1.25',
  ...p,
});

const codes = (f: OptionFormState) => Object.fromEntries(buildOptionDraft(f).issues.map((i) => [i.path, i.code]));

describe('initialOptionForm', () => {
  it('a new option opens at the time now; a stored one keeps its own, also when empty', () => {
    const defaults = { accountId: 1, today: '2026-12-14', now: '13:45', commission: null };
    expect(initialOptionForm(null, defaults).openTime).toBe('13:45');
    expect(initialOptionForm(mkOption({ openTime: null }), defaults).openTime).toBe('');
  });

  it('starts a new option with the defaults', () => {
    const f = initialOptionForm(null, { accountId: 4, today: '2026-12-04', commission: 2, strategyId: 7 });
    expect(f).toMatchObject({ accountId: 4, openDate: '2026-12-04', openCommission: '2', strategyId: 7, side: 'BUY', quantity: '1', closed: false });
  });

  it('shows a sold option as a positive number of contracts, with its closing fields', () => {
    const o = mkOption({ side: 'SELL', quantity: -3, closePrice: 0, closeDate: '2026-12-18', closeReason: 'EXPIRED', notes: 'n' });
    expect(initialOptionForm(o, { accountId: null, today: 'x', commission: null })).toMatchObject({
      side: 'SELL',
      quantity: '3',
      closed: true,
      closePrice: '0',
      closeDate: '2026-12-18',
      notes: 'n',
    });
  });
});

describe('buildOptionDraft', () => {
  it('builds the service draft; the sign comes from the side', () => {
    const { draft, issues } = buildOptionDraft(filled({ side: 'SELL', quantity: '-2', openTime: '15:30', notes: '  wheel  ' }));
    expect(issues).toEqual([]);
    expect(draft).toMatchObject({
      accountId: 1,
      underlyingSecurityId: 3,
      side: 'SELL',
      quantity: 2,
      strike: 76,
      delta: -0.3,
      iv: 45,
      openPrice: 1.25,
      openCommission: 1.5,
      openTime: '15:30',
      notes: 'wheel',
      closeDate: null,
      closePrice: null,
      closeCommission: 0,
    });
  });

  it('treats an empty commission as zero', () => {
    expect(buildOptionDraft(filled({ openCommission: '' })).draft?.openCommission).toBe(0);
  });

  it('reports the schema issues with stable codes', () => {
    expect(codes(filled({ accountId: null, underlyingSecurityId: null, expiryDate: '', strike: '', delta: '' }))).toEqual({
      accountId: 'required',
      underlyingSecurityId: 'required',
      expiryDate: 'required',
      strike: 'required',
      delta: 'required',
    });
    expect(codes(filled({ strike: '0', quantity: '0', openPrice: '-1', openCommission: '-2' }))).toEqual({
      strike: 'positive',
      quantity: 'not_zero',
      openPrice: 'not_negative',
      openCommission: 'not_negative',
    });
    expect(codes(filled({ strike: 'abc', expiryDate: '2026-02-30' }))).toEqual({ strike: 'number', expiryDate: 'invalid_date' });
  });

  it('includes the closing fields of a closed option and checks them', () => {
    const closed = filled({ closed: true, closeDate: '2026-12-10', closePrice: '0.5', closeCommission: '' });
    expect(buildOptionDraft(closed).draft).toMatchObject({ closeDate: '2026-12-10', closePrice: 0.5, closeCommission: 0, closeTime: null });
    expect(codes({ ...closed, closePrice: '' })).toEqual({ closePrice: 'required' });
    expect(codes({ ...closed, closeDate: '' })).toEqual({ closeDate: 'required' });
    expect(codes({ ...closed, closeDate: '2026-11-01' })).toEqual({ closeDate: 'before_open' });
  });
});

describe('buildOptionDraft date and quantity rules', () => {
  it('asks for a whole number of contracts', () => {
    expect(codes(filled({ quantity: '1.5' }))).toEqual({ quantity: 'whole_contracts' });
    expect(codes(filled({ quantity: '0.0000001' }))).toEqual({ quantity: 'whole_contracts' });
  });

  it('rejects an expiry before the open date and a close after the expiry', () => {
    expect(codes(filled({ expiryDate: '2026-12-03' }))).toEqual({ expiryDate: 'before_open' });
    const closed = filled({ closed: true, closePrice: '1', closeDate: '2026-12-19' });
    expect(codes(closed)).toEqual({ closeDate: 'after_expiry' });
    expect(codes({ ...closed, closeDate: '2026-12-18' })).toEqual({});
  });
});

describe('closeDateBounds / closeDateIssue', () => {
  const o = { openDate: '2026-11-01', expiryDate: '2026-12-18' };

  it('allows the open date up to the earlier of today and the expiry date', () => {
    expect(closeDateBounds(o, '2026-12-04')).toEqual({ min: '2026-11-01', max: '2026-12-04', initial: '2026-12-04' });
    // Past expiry (not yet expired automatically): the expiry day is the last allowed day.
    expect(closeDateBounds(o, '2026-12-20')).toEqual({ min: '2026-11-01', max: '2026-12-18', initial: '2026-12-18' });
  });

  it('names the broken rule', () => {
    expect(closeDateIssue('', o, '2026-12-04')).toBe('required');
    expect(closeDateIssue('2026-10-31', o, '2026-12-04')).toBe('before_open');
    expect(closeDateIssue('2026-12-19', o, '2026-12-20')).toBe('after_expiry');
    expect(closeDateIssue('2026-12-05', o, '2026-12-04')).toBe('in_future');
    expect(closeDateIssue('2026-12-18', o, '2026-12-20')).toBeNull();
  });
});

describe('optionPreview', () => {
  it('shows the generated name and the signed total', () => {
    const p = optionPreview(filled({ side: 'SELL', optionType: 'PUT' }), 'HPE');
    expect(p.name).toBe("HPE Dec18'26 76 P");
    expect(p.signedQuantity).toBe(-2);
    expect(p.total!.toNumber()).toBe(-250);
    expect(p.realisedPl).toBeNull();
  });

  it('waits for the missing parts', () => {
    const p = optionPreview(filled({ strike: '', openPrice: 'x' }), null);
    expect(p).toMatchObject({ name: null, total: null });
  });

  it('recomputes the P/L from the closing fields', () => {
    // Bought 2 at 1.25, closed at 2: (2 − 1.25) × 2 × 100 − 1.5 − 1 = 147.5.
    const p = optionPreview(filled({ closed: true, closeDate: '2026-12-10', closePrice: '2', closeCommission: '1' }), 'HPE');
    expect(p.realisedPl!.toNumber()).toBe(147.5);
  });
});

describe('closePreviewPl', () => {
  it('follows the addendum examples per contract', () => {
    expect(closePreviewPl({ quantity: 1, openPrice: 1, openCommission: 0 }, 1.2, 0).toNumber()).toBe(20);
    expect(closePreviewPl({ quantity: -1, openPrice: 1, openCommission: 0 }, 0.9, 0).toNumber()).toBe(10);
    expect(closePreviewPl({ quantity: -1, openPrice: 1, openCommission: 0 }, 1.2, 0).toNumber()).toBe(-20);
    expect(closePreviewPl({ quantity: -2, openPrice: 1, openCommission: 1 }, 0, 0).toNumber()).toBe(199);
  });
});

describe('manual last price in the form', () => {
  it('loads and sends the last price of an open option; empty sends null', () => {
    const o = mkOption({ lastPrice: 2.5 });
    expect(initialOptionForm(o, { accountId: null, today: 'x', commission: null }).lastPrice).toBe('2.5');
    expect(buildOptionDraft(filled({ lastPrice: '3.1' })).draft?.lastPrice).toBe(3.1);
    expect(buildOptionDraft(filled({ lastPrice: '' })).draft?.lastPrice).toBeNull();
    expect(codes(filled({ lastPrice: 'x' }))).toEqual({ lastPrice: 'number' });
    expect(codes(filled({ lastPrice: '-1' }))).toEqual({ lastPrice: 'not_negative' });
  });

  it('leaves a closed option\'s prices alone', () => {
    const f = filled({ closed: true, closeDate: '2026-12-10', closePrice: '1', lastPrice: '9' });
    expect(buildOptionDraft(f).draft).not.toHaveProperty('lastPrice');
  });
});
