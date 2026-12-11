import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FinancialRecord, Payment } from '../../../../types';
import {
  formatDate,
  getDealDeadlineBadge,
  hasUnpaidFinancialActivity,
  policyHasUnpaidActivity,
} from '../helpers';

const buildPayment = (overrides: Partial<Payment> = {}): Payment => ({
  id: overrides.id ?? 'payment-id',
  amount: overrides.amount ?? '100',
  description: overrides.description,
  note: overrides.note,
  scheduledDate: overrides.scheduledDate ?? null,
  actualDate: overrides.actualDate ?? null,
  financialRecords: overrides.financialRecords,
  deletedAt: overrides.deletedAt,
  createdAt: overrides.createdAt ?? new Date().toISOString(),
  updatedAt: overrides.updatedAt ?? new Date().toISOString(),
});

const buildRecord = (overrides: Partial<FinancialRecord> = {}): FinancialRecord => ({
  id: overrides.id ?? 'record-id',
  paymentId: overrides.paymentId ?? 'payment-id',
  amount: overrides.amount ?? '0',
  date: overrides.date ?? null,
  description: overrides.description,
  source: overrides.source,
  note: overrides.note,
  deletedAt: overrides.deletedAt,
  createdAt: overrides.createdAt ?? new Date().toISOString(),
  updatedAt: overrides.updatedAt ?? new Date().toISOString(),
});

describe('hasUnpaidFinancialActivity', () => {
  it('returns true when payment has no actualDate', () => {
    const payment = buildPayment({ actualDate: null });
    expect(hasUnpaidFinancialActivity(payment, [])).toBe(true);
  });

  it('returns true when a linked record lacks a date', () => {
    const payment = buildPayment({
      actualDate: '2025-01-01',
      financialRecords: [buildRecord({ date: '' })],
    });
    expect(hasUnpaidFinancialActivity(payment, [])).toBe(true);
  });

  it('returns false when payment and records are dated', () => {
    const payment = buildPayment({
      actualDate: '2025-01-01',
      financialRecords: [buildRecord({ date: '2025-01-02' })],
    });
    expect(hasUnpaidFinancialActivity(payment, [])).toBe(false);
  });

  it('ignores deleted records when checking dates', () => {
    const payment = buildPayment({
      actualDate: '2025-01-01',
      financialRecords: [buildRecord({ date: '', deletedAt: '2025-01-04' })],
    });
    expect(hasUnpaidFinancialActivity(payment, [])).toBe(false);
  });

  it('skips deleted payments even without dates', () => {
    const payment = buildPayment({
      actualDate: null,
      deletedAt: '2025-01-05',
    });
    expect(hasUnpaidFinancialActivity(payment, [])).toBe(false);
  });
});

describe('policyHasUnpaidActivity', () => {
  it('considers records pulled from global list when payment lacks embedded records', () => {
    const payment = buildPayment({
      id: 'p-global',
      actualDate: '2025-01-01',
      financialRecords: undefined,
    });
    const allRecords = [buildRecord({ paymentId: 'p-global', date: '' })];
    const map = new Map<string, Payment[]>();
    map.set('policy-1', [payment]);

    expect(policyHasUnpaidActivity('policy-1', map, allRecords)).toBe(true);
  });

  it('returns false when all payments and records are paid', () => {
    const payment = buildPayment({
      id: 'p-closed',
      actualDate: '2025-01-01',
      financialRecords: [buildRecord({ date: '2025-01-02' })],
    });
    const map = new Map<string, Payment[]>();
    map.set('policy-closed', [payment]);

    expect(policyHasUnpaidActivity('policy-closed', map, [])).toBe(false);
  });

  it('ignores deleted payments when evaluating the policy', () => {
    const payment = buildPayment({
      id: 'p-deleted',
      actualDate: null,
      deletedAt: '2025-01-06',
    });
    const map = new Map<string, Payment[]>();
    map.set('policy-deleted', [payment]);

    expect(policyHasUnpaidActivity('policy-deleted', map, [])).toBe(false);
  });
});

describe('deal deadlines as calendar dates', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ['2026-12-10', 'Просрочено: 10.12.2026', 'text-rose-800'],
    ['2026-12-11', 'Сегодня: 11.12.2026', 'text-rose-700'],
    ['2026-12-12', 'Скоро: 12.12.2026', 'text-orange-700'],
    ['2026-12-14', 'Скоро: 14.12.2026', 'text-orange-700'],
    ['2026-12-15', 'До 2 недель: 15.12.2026', 'text-amber-800'],
    ['2026-12-25', 'До 2 недель: 25.12.2026', 'text-amber-800'],
    ['2026-12-26', '26.12.2026', 'text-emerald-700'],
  ])('classifies %s by its calendar day', (date, label, tone) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 11, 23, 45));

    expect(getDealDeadlineBadge(date)).toMatchObject({ label, textClassName: tone });
  });

  it('renders inactive deadlines neutrally and preserves the date across time zones', () => {
    expect(formatDate('2026-12-11')).toBe('11.12.2026');
    expect(getDealDeadlineBadge('2026-12-11', true)).toMatchObject({
      label: '11.12.2026',
      textClassName: 'text-slate-600',
    });
    expect(getDealDeadlineBadge()).toMatchObject({
      label: 'Нет срока',
      textClassName: 'text-slate-600',
    });
  });
});
