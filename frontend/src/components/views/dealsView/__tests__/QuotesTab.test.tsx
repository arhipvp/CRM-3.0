import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Deal, Quote } from '../../../../types';
import { QuotesTab } from '../tabs/QuotesTab';

const selectedDeal: Deal = {
  id: 'deal-1',
  title: 'Сделка',
  clientId: 'client-1',
  status: 'open',
  createdAt: '2026-01-01T00:00:00Z',
  quotes: [],
  documents: [],
};

const buildQuote = (overrides: Partial<Quote> = {}): Quote => ({
  id: overrides.id ?? 'quote-1',
  dealId: overrides.dealId ?? 'deal-1',
  sellerId: overrides.sellerId ?? null,
  sellerName: overrides.sellerName ?? 'Менеджер',
  insuranceCompanyId: overrides.insuranceCompanyId ?? 'company-1',
  insuranceCompany: overrides.insuranceCompany ?? 'Компания',
  insuranceCompanyLogoUrl: overrides.insuranceCompanyLogoUrl ?? null,
  insuranceTypeId: overrides.insuranceTypeId ?? 'type-1',
  insuranceType: overrides.insuranceType ?? 'Каско',
  sumInsured: overrides.sumInsured === undefined ? 1000000 : overrides.sumInsured,
  premium: overrides.premium ?? 50000,
  deductible: overrides.deductible ?? null,
  officialDealer: overrides.officialDealer ?? false,
  gap: overrides.gap ?? false,
  comments: overrides.comments,
  createdAt: overrides.createdAt ?? '2026-01-01T00:00:00Z',
  deletedAt: overrides.deletedAt ?? null,
});

describe('QuotesTab', () => {
  afterEach(() => vi.useRealTimers());

  it('приглушает расчёты строго до границы двух календарных месяцев', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 3, 30, 12));
    const quotes = [
      buildQuote({
        id: 'old',
        insuranceCompany: 'Старый расчёт',
        createdAt: new Date(2026, 1, 27, 23, 59).toISOString(),
      }),
      buildQuote({
        id: 'boundary',
        insuranceCompany: 'Пограничный расчёт',
        createdAt: new Date(2026, 1, 28).toISOString(),
      }),
      buildQuote({
        id: 'recent',
        insuranceCompany: 'Свежий расчёт',
        createdAt: new Date(2026, 2, 1).toISOString(),
      }),
      buildQuote({
        id: 'invalid',
        insuranceCompany: 'Расчёт без даты',
        createdAt: '',
      }),
      buildQuote({
        id: 'deleted',
        insuranceCompany: 'Удалённый расчёт',
        createdAt: new Date(2026, 1, 27).toISOString(),
        deletedAt: new Date(2026, 2, 1).toISOString(),
      }),
    ];

    render(
      <QuotesTab
        selectedDeal={selectedDeal}
        quotes={quotes}
        onRequestAddQuote={vi.fn()}
        onRequestEditQuote={vi.fn()}
        onDeleteQuote={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    expect(screen.getByRole('row', { name: /Старый расчёт/ })).toHaveClass('quote-row-muted');
    expect(screen.getByRole('row', { name: /Пограничный расчёт/ })).not.toHaveClass(
      'quote-row-muted',
    );
    expect(screen.getByRole('row', { name: /Свежий расчёт/ })).not.toHaveClass('quote-row-muted');
    expect(screen.getByRole('row', { name: /Расчёт без даты/ })).not.toHaveClass('quote-row-muted');
    expect(screen.queryByRole('row', { name: /Удалённый расчёт/ })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('checkbox', { name: /Показывать удалённые/ }));
    const deletedRow = screen.getByRole('row', { name: /Удалённый расчёт/ });
    expect(deletedRow).toHaveClass('quote-row-muted', 'bg-rose-50/30');
    expect(within(deletedRow).getByText('Каско')).toHaveClass('line-through');
  });

  it('shows the insurance company logo when the quote provides one', () => {
    render(
      <QuotesTab
        selectedDeal={selectedDeal}
        quotes={[
          buildQuote({
            insuranceCompany: 'Альфа',
            insuranceCompanyLogoUrl: 'https://cdn.example.test/alfa.svg',
          }),
        ]}
        onRequestAddQuote={vi.fn()}
        onRequestEditQuote={vi.fn()}
        onDeleteQuote={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    expect(screen.getByAltText('Логотип Альфа')).toHaveAttribute(
      'src',
      'https://cdn.example.test/alfa.svg',
    );
    expect(screen.getByText('Альфа')).toBeInTheDocument();
  });

  it('форматирует франшизу как рубли и сортирует её как число', () => {
    render(
      <QuotesTab
        selectedDeal={selectedDeal}
        quotes={[
          buildQuote({ id: 'quote-1', insuranceCompany: 'Компания 1', deductible: 300000 }),
          buildQuote({ id: 'quote-2', insuranceCompany: 'Компания 2', deductible: 200000 }),
          buildQuote({ id: 'quote-3', insuranceCompany: 'Компания 3', deductible: null }),
        ]}
        onRequestAddQuote={vi.fn()}
        onRequestEditQuote={vi.fn()}
        onDeleteQuote={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    expect(screen.getByText(/300\s000,00\s₽/)).toBeInTheDocument();
    expect(screen.getByText(/200\s000,00\s₽/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /сортировать по: франшиза/i }));

    const rows = screen.getAllByRole('row').slice(1);
    expect(within(rows[0]).getByText('Компания 3')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Компания 2')).toBeInTheDocument();
    expect(within(rows[2]).getByText('Компания 1')).toBeInTheDocument();
  });

  it('показывает расчёт ОСАГО без суммы и открывает ссылку из комментария', () => {
    render(
      <QuotesTab
        selectedDeal={selectedDeal}
        quotes={[
          buildQuote({
            insuranceType: 'ОСАГО',
            sumInsured: null,
            comments: 'Pampadu: https://agents.pampadu.ru/app/insurance/osago/test',
          }),
        ]}
        onRequestAddQuote={vi.fn()}
        onRequestEditQuote={vi.fn()}
        onDeleteQuote={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    const row = screen.getAllByRole('row')[1];
    expect(within(row).getByText('—')).toBeInTheDocument();
    expect(within(row).getByRole('link', { name: /agents\.pampadu\.ru/ })).toHaveAttribute(
      'href',
      'https://agents.pampadu.ru/app/insurance/osago/test',
    );
  });
});
