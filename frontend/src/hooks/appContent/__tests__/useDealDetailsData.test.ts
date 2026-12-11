import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  fetchDeal,
  fetchDealsWithPagination,
  fetchPaymentsWithPagination,
  fetchPoliciesWithPagination,
  fetchQuotesByDeal,
  fetchTasksByDeal,
} from '../../../api';
import type { FilterParams, PaginatedResponse } from '../../../api';
import type { Deal, Policy } from '../../../types';
import { useAppData } from '../../useAppData';
import { useDealDetailsData } from '../useDealDetailsData';

vi.mock('../../../api', () => ({
  APIError: Error,
  fetchDeal: vi.fn(),
  fetchDealsWithPagination: vi.fn(),
  fetchPaymentsWithPagination: vi.fn(),
  fetchPoliciesWithPagination: vi.fn(),
  fetchQuotesByDeal: vi.fn(),
  fetchTasksByDeal: vi.fn(),
}));

const matchingDeal: Deal = {
  id: 'matching',
  title: 'Сделка из выдачи',
  clientId: 'client-1',
  executor: 'executor-1',
  status: 'open',
  createdAt: '2026-08-13T00:00:00Z',
  quotes: [],
  documents: [],
};

const noPage = { count: 0, next: null, previous: null, results: [] };
const noop = () => undefined;

const useScreen = (selectedDealId: string | null, filters: FilterParams) => {
  const app = useAppData();
  const details = useDealDetailsData({
    deals: app.dataState.deals,
    isAuthenticated: true,
    effectiveSelectedDealId: selectedDealId,
    previewDealId: null,
    dealFilters: filters,
    refreshDeals: app.refreshDeals,
    retainDeals: app.retainDeals,
    getDealsSessionSignal: app.getDealsSessionSignal,
    updateAppData: app.updateAppData,
    setError: app.setError,
    clearSelectedDealFocus: noop,
    selectDealById: noop,
    openDealPreviewById: noop,
  });
  return { app, details };
};

describe('useDealDetailsData', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(fetchDealsWithPagination).mockResolvedValue({
      ...noPage,
      count: 1,
      results: [matchingDeal],
    });
    vi.mocked(fetchPaymentsWithPagination).mockResolvedValue(noPage);
    vi.mocked(fetchPoliciesWithPagination).mockResolvedValue(noPage);
    vi.mocked(fetchQuotesByDeal).mockResolvedValue([]);
    vi.mocked(fetchTasksByDeal).mockResolvedValue([]);
  });

  it.each([
    { title: 'Сделка другого исполнителя', executor: 'executor-2' },
    { title: 'Закрытая сделка', status: 'won' as const },
  ])('открывает «$title» вне отфильтрованного списка', async (changes) => {
    const filters = { executor: 'executor-1' };
    const separateDeal = { ...matchingDeal, id: 'separate', ...changes };
    vi.mocked(fetchDeal).mockResolvedValue(separateDeal);
    const { result, rerender } = renderHook(
      (selectedDealId: string | null) => useScreen(selectedDealId, filters),
      { initialProps: null as string | null },
    );
    await act(async () => {
      await result.current.details.refreshFilteredDeals(filters);
    });

    rerender(separateDeal.id);
    await waitFor(() => {
      expect(result.current.details.dealsById.get(separateDeal.id)).toEqual(separateDeal);
    });
    expect(result.current.app.dealsList).toEqual([matchingDeal]);

    await act(async () => {
      await result.current.details.refreshCurrentDeals();
    });

    expect(result.current.details.dealsById.get(separateDeal.id)).toEqual(separateDeal);
    expect(result.current.app.dealsList).toEqual([matchingDeal]);
    expect(result.current.app.dealsTotalCount).toBe(1);
  });

  it('обновляет текущий фильтр после действия, начатого при предыдущем фильтре', async () => {
    const { result, rerender } = renderHook((filters) => useScreen(null, filters), {
      initialProps: { search: 'первый' },
    });
    const refresh = result.current.details.refreshCurrentDeals;
    rerender({ search: 'второй' });

    await act(async () => {
      await refresh();
    });

    expect(fetchDealsWithPagination).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: 'второй', page: 1 }),
      expect.anything(),
    );
  });

  it('отбрасывает запоздалый результат загрузки карточки в завершённой сессии', async () => {
    let finish!: (deal: Deal) => void;
    vi.mocked(fetchDeal).mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { result } = renderHook(() => useScreen(null, {}));

    const pending = result.current.details.syncDealsByIds(['old-account']);
    await act(async () => {
      result.current.app.resetDealsList();
      finish({ ...matchingDeal, id: 'old-account' });
      await pending;
    });

    expect(result.current.details.dealsById.has('old-account')).toBe(false);
  });

  it('загружает полисы заново после смены сессии и игнорирует старый ответ', async () => {
    const policy: Policy = {
      id: 'visible-to-current-user',
      number: 'POL-1',
      insuranceCompanyId: 'company-1',
      insuranceCompany: 'Ингосстрах',
      insuranceTypeId: 'type-1',
      insuranceType: 'Каско',
      dealId: matchingDeal.id,
      isVehicle: true,
      status: 'active',
      createdAt: matchingDeal.createdAt,
      updatedAt: matchingDeal.createdAt,
    };
    let finish!: (page: PaginatedResponse<Policy>) => void;
    vi.mocked(fetchPoliciesWithPagination)
      .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
      .mockResolvedValueOnce({ ...noPage, count: 1, results: [policy] });
    const { result } = renderHook(() => useScreen(null, {}));

    await act(async () => {
      const oldRequest = result.current.details.loadDealPolicies(matchingDeal.id);
      await Promise.resolve();
      result.current.app.resetDealsList();
      await result.current.details.loadDealPolicies(matchingDeal.id);
      finish({ ...noPage, count: 1, results: [{ ...policy, id: 'visible-to-old-user' }] });
      await oldRequest;
    });

    expect(fetchPoliciesWithPagination).toHaveBeenCalledTimes(2);
    expect(result.current.app.dataState.policies).toEqual([policy]);
  });
});
