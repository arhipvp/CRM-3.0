import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_TASKS_API_ORDERING } from '../../api/tasks';
import { buildDealsCacheKey } from '../../hooks/useAppData';
import { useAppData } from '../../hooks/useAppData';
import type { FilterParams } from '../../api';
import {
  fetchClientById,
  fetchClientsWithPagination,
  fetchDealsWithPagination,
  fetchFinancialRecordsWithPagination,
  fetchFinanceStatements,
  fetchFinanceStatementsWithPagination,
  fetchPaymentsWithPagination,
  fetchSalesChannels,
  fetchTasksWithPagination,
  fetchUsers,
} from '../../api';
import type { Deal } from '../../types';

vi.mock('../../api', () => ({
  DEFAULT_TASKS_API_ORDERING: '-priority,created_at',
  APIError: class APIError extends Error {},
  fetchClientById: vi.fn(),
  fetchClientsWithPagination: vi.fn(),
  fetchDealsWithPagination: vi.fn(),
  fetchFinancialRecordsWithPagination: vi.fn(),
  fetchFinanceStatements: vi.fn(),
  fetchFinanceStatementsWithPagination: vi.fn(),
  fetchPaymentsWithPagination: vi.fn(),
  fetchSalesChannels: vi.fn(),
  fetchTasksWithPagination: vi.fn(),
  fetchUsers: vi.fn(),
}));

const mockedFetchClients = vi.mocked(fetchClientsWithPagination);
const mockedFetchClientById = vi.mocked(fetchClientById);
const mockedFetchDealsWithPagination = vi.mocked(fetchDealsWithPagination);
const mockedFetchFinancialRecordsWithPagination = vi.mocked(fetchFinancialRecordsWithPagination);
const mockedFetchAllUnpaidStatements = vi.mocked(fetchFinanceStatements);
const mockedFetchFinanceStatements = vi.mocked(fetchFinanceStatementsWithPagination);
const mockedFetchPaymentsWithPagination = vi.mocked(fetchPaymentsWithPagination);
const mockedFetchSalesChannels = vi.mocked(fetchSalesChannels);
const mockedFetchTasks = vi.mocked(fetchTasksWithPagination);

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};
const mockedFetchUsers = vi.mocked(fetchUsers);

const createDeal = (id: string, overrides: Partial<Deal> = {}): Deal => ({
  id,
  title: `Deal ${id}`,
  clientId: 'client-1',
  status: 'open',
  createdAt: '2026-01-01T00:00:00Z',
  quotes: [],
  documents: [],
  ...overrides,
});

const dealPage = (results: Deal[], count: number, next: string | null = null) => ({
  count,
  next,
  previous: null,
  results,
});

beforeEach(() => {
  vi.resetAllMocks();
  mockedFetchClients.mockResolvedValue({ count: 0, next: null, previous: null, results: [] });
  mockedFetchUsers.mockResolvedValue([]);
  mockedFetchAllUnpaidStatements.mockResolvedValue([]);
  mockedFetchSalesChannels.mockResolvedValue([]);
  mockedFetchDealsWithPagination.mockResolvedValue(dealPage([createDeal('deal-1')], 1));
  mockedFetchPaymentsWithPagination.mockResolvedValue({
    count: 0,
    next: null,
    previous: null,
    results: [],
  });
  mockedFetchFinancialRecordsWithPagination.mockResolvedValue({
    count: 0,
    next: null,
    previous: null,
    results: [],
  });
  mockedFetchFinanceStatements.mockResolvedValue({
    count: 0,
    next: null,
    previous: null,
    results: [],
  });
  mockedFetchTasks.mockResolvedValue({ count: 0, next: null, previous: null, results: [] });
});

describe('buildDealsCacheKey', () => {
  it('is stable across entry ordering', () => {
    const base: FilterParams = {
      ordering: 'next_contact_date',
      search: 'example',
    };
    const swapped: FilterParams = {
      search: 'example',
      ordering: 'next_contact_date',
    };
    expect(buildDealsCacheKey(base)).toBe(buildDealsCacheKey(swapped));
  });

  it('ignores undefined values when building the key', () => {
    const filtered: FilterParams = {
      ordering: 'next_contact_date',
      search: undefined,
      show_deleted: false,
    };
    const explicitlySet: FilterParams = {
      ordering: 'next_contact_date',
      show_deleted: false,
    };
    expect(buildDealsCacheKey(filtered)).toBe(buildDealsCacheKey(explicitlySet));
  });
});

describe('useAppData loading strategy', () => {
  it('keeps an out-of-filter card accessible without adding it to the list', async () => {
    const { result } = renderHook(() => useAppData());
    const filters = { executor: 'executor-a' };
    const card = createDeal('deal-outside-list', { executor: 'executor-b' });

    await act(async () => {
      await result.current.refreshDeals(filters);
    });
    act(() => {
      result.current.retainDeals([card]);
    });

    expect(result.current.dataState.deals).toContainEqual(card);
    expect(result.current.dealsList.map((deal) => deal.id)).toEqual(['deal-1']);
    expect(result.current.dealsTotalCount).toBe(1);

    await act(async () => {
      await result.current.refreshDeals(filters, { force: true });
    });

    expect(result.current.dataState.deals).toContainEqual(card);
    expect(result.current.dealsList.map((deal) => deal.id)).toEqual(['deal-1']);
  });

  it('keeps out-of-filter cards out of appended results', async () => {
    mockedFetchDealsWithPagination
      .mockResolvedValueOnce(dealPage([createDeal('deal-1')], 2, '/deals/?page=2'))
      .mockResolvedValueOnce(dealPage([createDeal('deal-2')], 2));
    const { result } = renderHook(() => useAppData());
    const card = createDeal('deal-outside-list', { status: 'won' });

    await act(async () => {
      await result.current.refreshDeals();
    });
    act(() => {
      result.current.retainDeals([card]);
    });

    await act(async () => {
      await result.current.loadMoreDeals();
    });

    expect(result.current.dataState.deals).toContainEqual(card);
    expect(result.current.dealsList.map((deal) => deal.id)).toEqual(['deal-1', 'deal-2']);
    expect(result.current.dealsTotalCount).toBe(2);
  });

  it('deduplicates client detail loading and keeps hydrated clients across reference refreshes', async () => {
    const clientDeferred = deferred<never>();
    mockedFetchClientById.mockReturnValue(clientDeferred.promise);
    const { result } = renderHook(() => useAppData());

    let firstLoad!: Promise<unknown>;
    let secondLoad!: Promise<unknown>;
    act(() => {
      firstLoad = result.current.ensureClientLoaded('client-outside-page');
      secondLoad = result.current.ensureClientLoaded('client-outside-page');
    });

    expect(mockedFetchClientById).toHaveBeenCalledTimes(1);
    const hydratedClient = {
      id: 'client-outside-page',
      name: 'Клиент вне первой страницы',
      phone: '+79990000000',
      email: null,
      notes: 'Важная заметка',
      birthDate: null,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };
    await act(async () => {
      clientDeferred.resolve(hydratedClient as never);
      await Promise.all([firstLoad, secondLoad]);
    });

    mockedFetchClients.mockResolvedValueOnce({
      count: 1,
      next: null,
      previous: null,
      results: [
        {
          ...hydratedClient,
          id: 'client-first-page',
          name: 'Клиент первой страницы',
        } as never,
      ],
    });
    await act(async () => {
      await result.current.ensureReferenceData({ force: true });
    });

    expect(result.current.dataState.clients.map((client) => client.id)).toEqual([
      'client-first-page',
      'client-outside-page',
    ]);
  });

  it.each([false, true])(
    'preserves two pages after closing with show_closed=%s',
    async (showClosed) => {
      let eligibleDeals = Array.from({ length: 60 }, (_, index) => createDeal(`deal-${index}`));
      const closedDeal = createDeal(eligibleDeals[0].id, { status: 'won' });
      mockedFetchDealsWithPagination.mockImplementation(async ({ page = 1, page_size = 20 } = {}) =>
        dealPage(
          eligibleDeals.slice((page - 1) * page_size, page * page_size),
          eligibleDeals.length,
          page < 3 ? `/deals/?page=${page + 1}` : null,
        ),
      );
      const { result } = renderHook(() => useAppData());
      const filters = { executor: 'executor-a', ...(showClosed ? { show_closed: true } : {}) };

      await act(async () => {
        await result.current.refreshDeals(filters);
      });
      await act(async () => {
        await result.current.loadMoreDeals();
      });
      expect(result.current.dealsList).toEqual(eligibleDeals.slice(0, 40));

      act(() => result.current.applyClosedDealToList(closedDeal, filters));

      const expectedCount = showClosed ? 60 : 59;
      expect(result.current.dealsList).toHaveLength(showClosed ? 40 : 39);
      expect(result.current.dealsList.find((deal) => deal.id === closedDeal.id)).toEqual(
        showClosed ? closedDeal : undefined,
      );
      expect(result.current.dealsTotalCount).toBe(expectedCount);

      eligibleDeals = showClosed ? [closedDeal, ...eligibleDeals.slice(1)] : eligibleDeals.slice(1);
      await act(async () => {
        await result.current.refreshDeals(filters, { force: true });
      });

      expect(result.current.dealsList).toEqual(eligibleDeals.slice(0, 40));
      expect(result.current.dealsTotalCount).toBe(expectedCount);
      expect(result.current.dealsHasMore).toBe(true);
      expect(mockedFetchDealsWithPagination.mock.calls.map(([query]) => query)).toEqual(
        [1, 2, 1, 2].map((page) => expect.objectContaining({ ...filters, page, page_size: 20 })),
      );
    },
  );

  it('loads page two after pinned deals without skipping regular deals', async () => {
    const pinnedDeals = Array.from({ length: 25 }, (_, index) => ({
      id: `pinned-${index}`,
      title: `Pinned ${index}`,
      clientId: 'client-1',
      status: 'open' as const,
      isPinned: true,
      createdAt: `2026-02-${String(index + 1).padStart(2, '0')}T00:00:00Z`,
      quotes: [],
      documents: [],
    }));
    const regularDeals = Array.from({ length: 40 }, (_, index) => ({
      id: `regular-${index}`,
      title: `Regular ${index}`,
      clientId: 'client-1',
      status: 'open' as const,
      isPinned: false,
      createdAt: `2026-03-${String(index + 1).padStart(2, '0')}T00:00:00Z`,
      quotes: [],
      documents: [],
    }));

    mockedFetchDealsWithPagination
      .mockResolvedValueOnce({
        count: 65,
        next: '/deals/?page=2',
        previous: null,
        results: [...pinnedDeals, ...regularDeals.slice(0, 20)],
      })
      .mockResolvedValueOnce({
        count: 65,
        next: null,
        previous: '/deals/?page=1',
        results: regularDeals.slice(20),
      });

    const { result } = renderHook(() => useAppData());

    await act(async () => {
      await result.current.refreshDeals();
    });
    await act(async () => {
      await result.current.loadMoreDeals();
    });

    expect(mockedFetchDealsWithPagination).toHaveBeenNthCalledWith(
      2,
      {
        ordering: 'next_contact_date',
        include: 'client_active_deals_count',
        page: 2,
        page_size: 20,
      },
      expect.objectContaining({ embed: 'none', signal: expect.any(AbortSignal) }),
    );
    expect(result.current.dealsList).toEqual([...pinnedDeals, ...regularDeals]);
  });

  it('refreshes 60 regular deals plus pins and continues from the next unseen page', async () => {
    const pinned = [
      createDeal('pinned-second', { isPinned: true }),
      createDeal('pinned-first', { isPinned: true }),
    ];
    let regular = Array.from({ length: 80 }, (_, index) => createDeal(`regular-${index}`));
    mockedFetchDealsWithPagination.mockImplementation(async ({ page = 1, page_size = 20 } = {}) => {
      const size = Math.min(page_size, 50);
      const rows = regular.slice((page - 1) * size, page * size);
      return dealPage(
        page === 1 ? [...pinned, ...rows] : rows,
        pinned.length + regular.length,
        page * size < regular.length ? `https://crm.example/api/v1/deals/?page=${page + 1}` : null,
      );
    });
    const { result } = renderHook(() => useAppData());

    await act(async () => {
      await result.current.refreshDeals();
    });
    await act(async () => {
      await result.current.loadMoreDeals();
    });
    await act(async () => {
      await result.current.loadMoreDeals();
    });
    expect(result.current.dealsList).toEqual([...pinned, ...regular.slice(0, 60)]);

    regular = [...regular.slice(1), regular[0]];
    await act(async () => {
      await result.current.refreshDeals(undefined, { force: true, preserveLoadedCount: true });
    });
    expect(result.current.dealsList).toEqual([...pinned, ...regular.slice(0, 60)]);

    await act(async () => {
      await result.current.loadMoreDeals();
    });

    expect(result.current.dealsList).toEqual([...pinned, ...regular]);
    expect(result.current.dealsHasMore).toBe(false);
    expect(mockedFetchDealsWithPagination.mock.calls.map(([filters]) => filters?.page)).toEqual([
      1, 2, 3, 1, 2, 3, 4,
    ]);
    expect(
      mockedFetchDealsWithPagination.mock.calls.every(([filters]) => filters?.page_size === 20),
    ).toBe(true);
  });

  it.each(['success', 'failure'] as const)(
    'can load more under a new filter while the cancelled request completes with %s',
    async (outcome) => {
      const oldPage = deferred<ReturnType<typeof dealPage>>();
      const firstMatch = createDeal('filtered-first');
      const lastMatch = createDeal('filtered-second');
      mockedFetchDealsWithPagination
        .mockResolvedValueOnce(dealPage([createDeal('old-first')], 99, '/deals/?page=2'))
        .mockReturnValueOnce(oldPage.promise)
        .mockResolvedValueOnce(dealPage([firstMatch], 2, '/deals/?page=2'))
        .mockResolvedValueOnce(dealPage([lastMatch], 2));
      const { result } = renderHook(() => useAppData());

      await act(async () => {
        await result.current.refreshDeals();
      });
      let oldLoad!: Promise<void>;
      act(() => {
        oldLoad = result.current.loadMoreDeals();
      });
      const oldSignal = mockedFetchDealsWithPagination.mock.calls[1][1]?.signal;
      expect(result.current.isLoadingMoreDeals).toBe(true);

      await act(async () => {
        await result.current.refreshDeals({ search: 'new filter' });
      });

      expect(oldSignal?.aborted).toBe(true);
      expect(result.current.isLoadingMoreDeals).toBe(false);
      expect(result.current.dealsList).toEqual([firstMatch]);

      await act(async () => {
        await result.current.loadMoreDeals();
        if (outcome === 'success') {
          oldPage.resolve(dealPage([createDeal('old-second')], 99, '/deals/?page=3'));
        } else {
          oldPage.reject(new Error('Previous filter request failed'));
        }
        await oldLoad;
      });

      expect(result.current.dealsList).toEqual([firstMatch, lastMatch]);
      expect(result.current.dealsTotalCount).toBe(2);
      expect(result.current.dealsHasMore).toBe(false);
      expect(result.current.dealsListError).toBeNull();
      expect(result.current.error).toBeNull();
    },
  );

  it('blocks load more before the new filter has its first page', async () => {
    const newPage = deferred<ReturnType<typeof dealPage>>();
    const firstMatch = createDeal('filtered-first');
    const lastMatch = createDeal('filtered-second');
    mockedFetchDealsWithPagination
      .mockResolvedValueOnce(dealPage([createDeal('old-first')], 99, '/deals/?page=2'))
      .mockReturnValueOnce(newPage.promise)
      .mockResolvedValueOnce(dealPage([lastMatch], 2));
    const { result } = renderHook(() => useAppData());

    await act(async () => {
      await result.current.refreshDeals();
    });
    let filtering!: Promise<unknown>;
    act(() => {
      filtering = result.current.refreshDeals({ search: 'new filter' });
    });
    expect(result.current.isDealsListLoading).toBe(true);

    await act(async () => {
      await result.current.loadMoreDeals();
    });

    expect(mockedFetchDealsWithPagination).toHaveBeenCalledTimes(2);
    await act(async () => {
      newPage.resolve(dealPage([firstMatch], 2, '/deals/?page=2'));
      await filtering;
    });
    await act(async () => {
      await result.current.loadMoreDeals();
    });

    expect(mockedFetchDealsWithPagination).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: 'new filter', page: 2, page_size: 20 }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(result.current.isDealsListLoading).toBe(false);
    expect(result.current.dealsList).toEqual([firstMatch, lastMatch]);
  });

  it('starts on page one when returning to a previously loaded filter', async () => {
    const filterA = { executor: 'executor-a' };
    const filterB = { executor: 'executor-b' };
    const updatedFirst = createDeal('updated-first-a');
    mockedFetchDealsWithPagination
      .mockResolvedValueOnce(dealPage([createDeal('first-a')], 2, '/deals/?page=2'))
      .mockResolvedValueOnce(dealPage([createDeal('second-a')], 2))
      .mockResolvedValueOnce(dealPage([createDeal('first-b')], 1))
      .mockResolvedValueOnce(dealPage([updatedFirst], 2, '/deals/?page=2'));
    const { result } = renderHook(() => useAppData());

    await act(async () => {
      await result.current.refreshDeals(filterA);
    });
    await act(async () => {
      await result.current.loadMoreDeals();
    });
    expect(result.current.dealsList).toHaveLength(2);

    await act(async () => {
      await result.current.refreshDeals(filterB);
    });
    await act(async () => {
      await result.current.refreshDeals(filterA);
    });

    expect(result.current.dealsList).toEqual([updatedFirst]);
    expect(result.current.dealsHasMore).toBe(true);
    expect(mockedFetchDealsWithPagination.mock.calls.map(([query]) => query)).toEqual([
      expect.objectContaining({ ...filterA, page: 1 }),
      expect.objectContaining({ ...filterA, page: 2 }),
      expect.objectContaining({ ...filterB, page: 1 }),
      expect.objectContaining({ ...filterA, page: 1 }),
    ]);
  });

  it('retries the same continuation after a network failure and avoids duplicate rows', async () => {
    const first = createDeal('deal-1');
    const second = createDeal('deal-2');
    mockedFetchDealsWithPagination
      .mockResolvedValueOnce(dealPage([first], 2, '/deals/?page=3'))
      .mockRejectedValueOnce(new Error('Connection interrupted'))
      .mockResolvedValueOnce(dealPage([first, second], 2));
    const { result } = renderHook(() => useAppData());

    await act(async () => {
      await result.current.refreshDeals();
    });
    await act(async () => {
      await result.current.loadMoreDeals();
    });
    expect(result.current.isLoadingMoreDeals).toBe(false);
    expect(result.current.dealsList).toEqual([first]);
    expect(result.current.dealsHasMore).toBe(true);
    expect(result.current.dealsListError).toContain('Connection interrupted');

    await act(async () => {
      await result.current.loadMoreDeals();
    });

    expect(result.current.dealsList).toEqual([first, second]);
    expect(result.current.dealsHasMore).toBe(false);
    expect(result.current.dealsListError).toBeNull();
    expect(mockedFetchDealsWithPagination.mock.calls.map(([filters]) => filters?.page)).toEqual([
      1, 3, 3,
    ]);
  });

  it('keeps the previous complete list if reloading its second page fails', async () => {
    const first = createDeal('deal-1');
    const second = createDeal('deal-2');
    const nextFirst = createDeal('deal-3');
    const nextSecond = createDeal('deal-4');
    const failedPage = deferred<ReturnType<typeof dealPage>>();
    mockedFetchDealsWithPagination
      .mockResolvedValueOnce(dealPage([first], 2, '/deals/?page=2'))
      .mockResolvedValueOnce(dealPage([second], 2))
      .mockResolvedValueOnce(dealPage([nextFirst], 2, '/deals/?page=2'))
      .mockReturnValueOnce(failedPage.promise)
      .mockResolvedValueOnce(dealPage([nextFirst], 2, '/deals/?page=2'))
      .mockResolvedValueOnce(dealPage([nextSecond], 2));
    const { result } = renderHook(() => useAppData());

    await act(async () => {
      await result.current.refreshDeals();
    });
    await act(async () => {
      await result.current.loadMoreDeals();
    });
    let refresh!: Promise<Deal[]>;
    await act(async () => {
      refresh = result.current.refreshDeals(undefined, { force: true });
    });
    expect(result.current.dealsList).toEqual([first, second]);

    await act(async () => {
      failedPage.reject(new Error('Connection interrupted'));
      await expect(refresh).rejects.toThrow('Connection interrupted');
    });
    expect(result.current.dealsList).toEqual([first, second]);
    expect(result.current.dealsListError).toContain('Connection interrupted');

    await act(async () => {
      await result.current.refreshDeals(undefined, { force: true });
    });
    expect(result.current.dealsList).toEqual([nextFirst, nextSecond]);
    expect(result.current.dealsListError).toBeNull();
  });

  it('loadData requests only deals on startup', async () => {
    const { result } = renderHook(() => useAppData());

    await act(async () => {
      await result.current.loadData();
    });

    expect(mockedFetchClients).not.toHaveBeenCalled();
    expect(mockedFetchUsers).not.toHaveBeenCalled();
    expect(mockedFetchSalesChannels).not.toHaveBeenCalled();
    expect(mockedFetchDealsWithPagination).toHaveBeenCalled();
    expect(mockedFetchPaymentsWithPagination).not.toHaveBeenCalled();
    expect(mockedFetchFinancialRecordsWithPagination).not.toHaveBeenCalled();
    expect(mockedFetchFinanceStatements).not.toHaveBeenCalled();
    expect(mockedFetchTasks).not.toHaveBeenCalled();
  });

  it('loads reference data once when concurrent consumers request it', async () => {
    const clientsDeferred = deferred<{
      count: number;
      next: null;
      previous: null;
      results: never[];
    }>();
    mockedFetchClients.mockReturnValueOnce(clientsDeferred.promise);
    const { result } = renderHook(() => useAppData());

    let firstPromise: Promise<void> | undefined;
    let secondPromise: Promise<void> | undefined;
    await act(async () => {
      firstPromise = result.current.ensureReferenceData();
      secondPromise = result.current.ensureReferenceData();
    });

    expect(mockedFetchClients).toHaveBeenCalledTimes(1);
    expect(mockedFetchUsers).toHaveBeenCalledTimes(1);
    expect(mockedFetchSalesChannels).toHaveBeenCalledTimes(1);

    await act(async () => {
      clientsDeferred.resolve({ count: 0, next: null, previous: null, results: [] });
      await Promise.all([firstPromise, secondPromise]);
    });

    await act(async () => {
      await result.current.ensureReferenceData();
    });
    expect(mockedFetchClients).toHaveBeenCalledTimes(1);
  });

  it('loads finance and tasks lazily via ensure* methods', async () => {
    const { result } = renderHook(() => useAppData());

    await act(async () => {
      await result.current.ensureCommissionsDataLoaded();
    });
    await act(async () => {
      await result.current.ensureFinanceDataLoaded();
    });
    await act(async () => {
      await result.current.ensureTasksLoaded();
    });

    await waitFor(() => {
      expect(mockedFetchPaymentsWithPagination).toHaveBeenCalledTimes(1);
      expect(mockedFetchFinancialRecordsWithPagination).toHaveBeenCalledTimes(1);
      expect(mockedFetchFinanceStatements).toHaveBeenCalledTimes(1);
      expect(mockedFetchTasks).toHaveBeenCalledTimes(1);
    });
    expect(mockedFetchTasks).toHaveBeenCalledWith({
      ordering: DEFAULT_TASKS_API_ORDERING,
      show_deleted: false,
      active_only: true,
      page: 1,
      page_size: 50,
      search: undefined,
      status: undefined,
      priority: undefined,
      assignee: undefined,
    });
  });

  it('publishes one server task page and its total count', async () => {
    mockedFetchTasks.mockImplementationOnce(async () => {
      const firstTask = {
        id: 'task-first',
        title: 'Первая страница',
        status: 'todo',
        priority: 'normal',
        checklist: [],
        createdAt: '2026-01-01T00:00:00Z',
      } as never;
      return {
        count: 123,
        next: '/tasks/?page=2',
        previous: null,
        results: [firstTask],
      };
    });

    const { result } = renderHook(() => useAppData());
    await act(async () => {
      await result.current.ensureTasksLoaded();
    });

    expect(result.current.dataState.tasks.map((task) => task.id)).toEqual(['task-first']);
    expect(result.current.tasksTotalCount).toBe(123);
    expect(result.current.isTasksLoading).toBe(false);
  });

  it('loads commissions snapshot using only statements data', async () => {
    const { result } = renderHook(() => useAppData());

    await act(async () => {
      await result.current.ensureCommissionsDataLoaded();
    });

    expect(mockedFetchFinancialRecordsWithPagination).not.toHaveBeenCalled();
    expect(mockedFetchFinanceStatements).toHaveBeenCalledTimes(1);
    expect(mockedFetchPaymentsWithPagination).not.toHaveBeenCalled();
    expect(result.current.hasCommissionsSnapshotLoaded).toBe(true);
  });

  it('passes the deleted filter to every statement page and resets pagination', async () => {
    const page = { count: 3, next: '/finance_statements/?page=2', previous: null, results: [] };
    mockedFetchFinanceStatements.mockResolvedValue(page);
    const { result } = renderHook(() => useAppData());

    await act(async () => {
      await result.current.ensureCommissionsDataLoaded({ showDeleted: true });
    });
    await act(async () => {
      await result.current.loadMoreStatements();
    });
    expect(mockedFetchFinanceStatements).toHaveBeenNthCalledWith(1, {
      page: 1,
      paid: true,
      show_deleted: true,
    });
    expect(mockedFetchFinanceStatements).toHaveBeenNthCalledWith(2, {
      page: 2,
      paid: true,
      show_deleted: true,
    });

    await act(async () => {
      await result.current.ensureCommissionsDataLoaded({ showDeleted: false });
    });
    await act(async () => {
      await result.current.loadMoreStatements();
    });
    expect(mockedFetchFinanceStatements).toHaveBeenNthCalledWith(3, {
      page: 1,
      paid: true,
      show_deleted: false,
    });
    expect(mockedFetchFinanceStatements).toHaveBeenNthCalledWith(4, {
      page: 2,
      paid: true,
      show_deleted: false,
    });
    expect(mockedFetchAllUnpaidStatements).toHaveBeenNthCalledWith(1, {
      paid: false,
      show_deleted: true,
    });
    expect(mockedFetchAllUnpaidStatements).toHaveBeenNthCalledWith(2, {
      paid: false,
      show_deleted: false,
    });
  });

  it('loads all unpaid statements and paginates only paid statements without duplicates', async () => {
    const unpaid = Array.from({ length: 55 }, (_, index) => ({
      id: `unpaid-${index}`,
      name: `Unpaid ${index}`,
      statementType: 'income' as const,
      status: 'draft' as const,
      paidAt: null,
      createdAt: '2026-01-02T00:00:00Z',
      updatedAt: '2026-01-02T00:00:00Z',
    }));
    const paid = {
      ...unpaid[0],
      id: 'paid-1',
      paidAt: '2026-01-04',
      status: 'paid' as const,
      createdAt: '2026-01-04T00:00:00Z',
    };
    mockedFetchAllUnpaidStatements.mockResolvedValue(unpaid);
    mockedFetchFinanceStatements
      .mockResolvedValueOnce({ count: 2, next: '/next', previous: null, results: [paid] })
      .mockResolvedValueOnce({
        count: 2,
        next: null,
        previous: '/previous',
        results: [
          { ...paid, name: 'Stale duplicate' },
          { ...paid, id: 'paid-2', createdAt: '2026-01-01T00:00:00Z' },
        ],
      });
    const { result } = renderHook(() => useAppData());
    await act(async () => {
      await result.current.ensureCommissionsDataLoaded();
    });
    expect(result.current.dataState.statements).toHaveLength(56);
    expect(result.current.statementsTotalCount).toBe(57);
    expect(result.current.statementsHasMore).toBe(true);
    await act(async () => {
      await result.current.loadMoreStatements();
    });
    expect(mockedFetchAllUnpaidStatements).toHaveBeenCalledTimes(1);
    expect(mockedFetchFinanceStatements).toHaveBeenLastCalledWith({
      page: 2,
      paid: true,
      show_deleted: false,
    });
    expect(result.current.dataState.statements.map((statement) => statement.id)).toEqual([
      'paid-1',
      ...unpaid.map((statement) => statement.id),
      'paid-2',
    ]);
    expect(result.current.statementsTotalCount).toBe(57);
    expect(result.current.statementsHasMore).toBe(false);
    expect(result.current.dataState.statements[0].name).toBe(paid.name);
  });

  it('publishes the unpaid and paid snapshots together after both requests complete', async () => {
    const unpaid = deferred<Awaited<ReturnType<typeof fetchFinanceStatements>>>();
    mockedFetchAllUnpaidStatements.mockReturnValueOnce(unpaid.promise);
    const { result } = renderHook(() => useAppData());
    let loading: Promise<void> | undefined;
    await act(async () => {
      loading = result.current.ensureCommissionsDataLoaded();
    });
    expect(result.current.hasCommissionsSnapshotLoaded).toBe(false);
    expect(result.current.isCommissionsDataLoading).toBe(true);
    await act(async () => {
      unpaid.resolve([]);
      await loading;
    });
    expect(result.current.hasCommissionsSnapshotLoaded).toBe(true);
  });

  it('ignores an old first page when the deleted filter changes during loading', async () => {
    const oldPage = deferred<Awaited<ReturnType<typeof fetchFinanceStatementsWithPagination>>>();
    mockedFetchFinanceStatements.mockReturnValueOnce(oldPage.promise);
    const { result } = renderHook(() => useAppData());
    let oldLoad: Promise<void> | undefined;
    await act(async () => {
      oldLoad = result.current.ensureCommissionsDataLoaded();
    });
    await act(async () => {
      await result.current.ensureCommissionsDataLoaded({ showDeleted: true });
    });
    await act(async () => {
      oldPage.resolve({ count: 99, next: '/old', previous: null, results: [] });
      await oldLoad;
    });
    expect(result.current.statementsTotalCount).toBe(0);
    expect(result.current.statementsHasMore).toBe(false);
    expect(result.current.isCommissionsDataLoading).toBe(false);
  });

  it('discards a stale next page and its error after changing the deleted filter', async () => {
    const oldPage = deferred<Awaited<ReturnType<typeof fetchFinanceStatementsWithPagination>>>();
    mockedFetchFinanceStatements
      .mockResolvedValueOnce({ count: 3, next: '/next', previous: null, results: [] })
      .mockReturnValueOnce(oldPage.promise);
    const { result } = renderHook(() => useAppData());
    await act(async () => {
      await result.current.ensureCommissionsDataLoaded();
    });
    let oldLoad: Promise<void> | undefined;
    await act(async () => {
      oldLoad = result.current.loadMoreStatements();
    });
    await act(async () => {
      await result.current.ensureCommissionsDataLoaded({ showDeleted: true });
    });
    await act(async () => {
      oldPage.reject(new Error('Old filter request failed'));
      await oldLoad;
    });
    expect(result.current.statementsTotalCount).toBe(0);
    expect(result.current.statementsHasMore).toBe(false);
    expect(result.current.isLoadingMoreStatements).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it('ignores stale next-page rows after a forced refresh following restoration', async () => {
    const oldPage = deferred<Awaited<ReturnType<typeof fetchFinanceStatementsWithPagination>>>();
    mockedFetchFinanceStatements
      .mockResolvedValueOnce({ count: 3, next: '/next', previous: null, results: [] })
      .mockReturnValueOnce(oldPage.promise);
    const { result } = renderHook(() => useAppData());
    await act(async () => {
      await result.current.ensureCommissionsDataLoaded({ showDeleted: true });
    });
    let oldLoad: Promise<void> | undefined;
    await act(async () => {
      oldLoad = result.current.loadMoreStatements();
    });
    await act(async () => {
      await result.current.ensureCommissionsDataLoaded({ force: true });
    });
    await act(async () => {
      oldPage.resolve({
        count: 99,
        next: '/old',
        previous: null,
        results: [{ id: 'stale' } as never],
      });
      await oldLoad;
    });
    expect(mockedFetchFinanceStatements).toHaveBeenLastCalledWith({
      page: 1,
      paid: true,
      show_deleted: true,
    });
    expect(result.current.dataState.statements).toEqual([]);
    expect(result.current.statementsTotalCount).toBe(0);
    expect(result.current.isLoadingMoreStatements).toBe(false);
  });

  it('forces a fresh finance request after restoration instead of reusing a pending snapshot', async () => {
    const oldPayments = deferred<Awaited<ReturnType<typeof fetchPaymentsWithPagination>>>();
    mockedFetchPaymentsWithPagination.mockReturnValueOnce(oldPayments.promise);
    const { result } = renderHook(() => useAppData());
    let oldLoad: Promise<void> | undefined;
    await act(async () => {
      oldLoad = result.current.ensureFinanceDataLoaded();
    });
    await act(async () => {
      await result.current.ensureFinanceDataLoaded({ force: true });
    });
    expect(mockedFetchPaymentsWithPagination).toHaveBeenCalledTimes(2);
    await act(async () => {
      oldPayments.resolve({
        count: 1,
        next: null,
        previous: null,
        results: [{ id: 'stale-payment' } as never],
      });
      await oldLoad;
    });
    expect(result.current.dataState.payments).toEqual([]);
    expect(result.current.hasFinanceSnapshotLoaded).toBe(true);
  });

  it('reuses the same in-flight finance load promise', async () => {
    const paymentsDeferred = deferred<{
      count: number;
      next: string | null;
      previous: string | null;
      results: never[];
    }>();
    const recordsDeferred = deferred<{
      count: number;
      next: string | null;
      previous: string | null;
      results: never[];
    }>();
    mockedFetchPaymentsWithPagination.mockReturnValueOnce(paymentsDeferred.promise);
    mockedFetchFinancialRecordsWithPagination.mockReturnValueOnce(recordsDeferred.promise);

    const { result } = renderHook(() => useAppData());

    let firstPromise: Promise<void> | undefined;
    let secondPromise: Promise<void> | undefined;

    await act(async () => {
      firstPromise = result.current.ensureFinanceDataLoaded();
      secondPromise = result.current.ensureFinanceDataLoaded();
    });

    expect(mockedFetchFinancialRecordsWithPagination).toHaveBeenCalledTimes(1);
    expect(mockedFetchFinanceStatements).not.toHaveBeenCalled();

    await act(async () => {
      recordsDeferred.resolve({ count: 0, next: null, previous: null, results: [] });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(mockedFetchPaymentsWithPagination).toHaveBeenCalledTimes(1);
    });

    await act(async () => {
      paymentsDeferred.resolve({
        count: 0,
        next: null,
        previous: null,
        results: [],
      });
      await Promise.all([firstPromise, secondPromise]);
    });
  });

  it('does not overwrite local finance edits with a stale full reload response', async () => {
    const paymentsDeferred = deferred<{
      count: number;
      next: string | null;
      previous: string | null;
      results: Array<{
        id: string;
        amount: string;
        createdAt: string;
        updatedAt: string;
      }>;
    }>();

    mockedFetchPaymentsWithPagination.mockReturnValueOnce(paymentsDeferred.promise as never);
    mockedFetchFinancialRecordsWithPagination.mockResolvedValueOnce({
      count: 0,
      next: null,
      previous: null,
      results: [],
    });
    mockedFetchFinanceStatements.mockResolvedValueOnce({
      count: 0,
      next: null,
      previous: null,
      results: [],
    });

    const { result } = renderHook(() => useAppData());

    let financePromise: Promise<void> | undefined;
    await act(async () => {
      financePromise = result.current.ensureFinanceDataLoaded();
    });

    await act(async () => {
      result.current.updateAppData(() => ({
        payments: [
          {
            id: 'local-payment',
            amount: '777',
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z',
          } as never,
        ],
      }));
    });

    await act(async () => {
      paymentsDeferred.resolve({
        count: 1,
        next: null,
        previous: null,
        results: [
          {
            id: 'server-payment',
            amount: '100',
            createdAt: '2026-01-02T00:00:00Z',
            updatedAt: '2026-01-02T00:00:00Z',
          },
        ],
      });
      await financePromise;
    });

    expect(result.current.dataState.payments.map((payment) => payment.id)).toEqual([
      'local-payment',
    ]);
  });

  it('retries commissions snapshot load after a stale response and marks it as loaded', async () => {
    const statementsDeferred = deferred<{
      count: number;
      next: string | null;
      previous: string | null;
      results: Array<{
        id: string;
        name: string;
        statementType: 'income' | 'expense';
        status: 'draft' | 'paid';
        createdAt: string;
        updatedAt: string;
      }>;
    }>();

    mockedFetchFinanceStatements.mockReturnValueOnce(statementsDeferred.promise as never);
    mockedFetchFinanceStatements.mockResolvedValueOnce({
      count: 1,
      next: null,
      previous: null,
      results: [
        {
          id: 'server-statement',
          name: 'Повторная ведомость',
          statementType: 'income',
          status: 'draft',
          createdAt: '2026-01-03T00:00:00Z',
          updatedAt: '2026-01-03T00:00:00Z',
        } as never,
      ],
    });

    const { result } = renderHook(() => useAppData());

    let commissionsPromise: Promise<void> | undefined;
    await act(async () => {
      commissionsPromise = result.current.ensureCommissionsDataLoaded();
    });

    await act(async () => {
      result.current.updateAppData(() => ({
        statements: [
          {
            id: 'local-statement',
            name: 'Локальная ведомость',
            statementType: 'income',
            status: 'draft',
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z',
          } as never,
        ],
      }));
    });

    await act(async () => {
      statementsDeferred.resolve({
        count: 1,
        next: null,
        previous: null,
        results: [
          {
            id: 'stale-statement',
            name: 'Устаревшая ведомость',
            statementType: 'income',
            status: 'draft',
            createdAt: '2026-01-02T00:00:00Z',
            updatedAt: '2026-01-02T00:00:00Z',
          },
        ],
      });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(mockedFetchFinanceStatements).toHaveBeenCalledTimes(2);
    });

    await act(async () => {
      await commissionsPromise;
    });

    expect(result.current.hasCommissionsSnapshotLoaded).toBe(true);
    expect(result.current.dataState.statements.map((statement) => statement.id)).toEqual([
      'server-statement',
    ]);
  });

  it('preserves finance snapshot when startup load finishes after separate commissions load', async () => {
    const dealsDeferred = deferred<{
      count: number;
      next: string | null;
      previous: string | null;
      results: Array<{
        id: string;
        title: string;
        clientId: string;
        status: 'open' | 'won' | 'lost' | 'on_hold';
        createdAt: string;
        quotes: [];
        documents: [];
      }>;
    }>();
    const clientsDeferred = deferred<{
      count: number;
      next: null;
      previous: null;
      results: never[];
    }>();
    const usersDeferred = deferred<never[]>();
    const channelsDeferred = deferred<never[]>();

    mockedFetchDealsWithPagination.mockReturnValueOnce(dealsDeferred.promise);
    mockedFetchClients.mockReturnValueOnce(clientsDeferred.promise);
    mockedFetchUsers.mockReturnValueOnce(usersDeferred.promise);
    mockedFetchSalesChannels.mockReturnValueOnce(channelsDeferred.promise);
    mockedFetchFinancialRecordsWithPagination.mockResolvedValueOnce({
      count: 1,
      next: null,
      previous: null,
      results: [
        {
          id: 'record-1',
          paymentId: 'payment-1',
          amount: '120',
          createdAt: '2026-01-02T00:00:00Z',
          updatedAt: '2026-01-02T00:00:00Z',
        } as never,
      ],
    });
    mockedFetchFinanceStatements.mockResolvedValueOnce({
      count: 1,
      next: null,
      previous: null,
      results: [
        {
          id: 'statement-1',
          name: 'Ведомость 1',
          statementType: 'income',
          status: 'draft',
          createdAt: '2026-01-02T00:00:00Z',
          updatedAt: '2026-01-02T00:00:00Z',
        } as never,
      ],
    });
    mockedFetchPaymentsWithPagination.mockResolvedValueOnce({
      count: 1,
      next: null,
      previous: null,
      results: [
        {
          id: 'payment-1',
          amount: '500',
          createdAt: '2026-01-02T00:00:00Z',
          updatedAt: '2026-01-02T00:00:00Z',
        } as never,
      ],
    });

    const { result } = renderHook(() => useAppData());

    let loadPromise: Promise<void> | undefined;
    let commissionsPromise: Promise<void> | undefined;
    let financePromise: Promise<void> | undefined;

    await act(async () => {
      loadPromise = result.current.loadData();
    });

    await act(async () => {
      commissionsPromise = result.current.ensureCommissionsDataLoaded();
      await commissionsPromise;
    });

    await act(async () => {
      financePromise = result.current.ensureFinanceDataLoaded();
      await financePromise;
    });

    expect(result.current.dataState.statements.map((statement) => statement.id)).toEqual([
      'statement-1',
    ]);
    expect(result.current.dataState.financialRecords.map((record) => record.id)).toEqual([
      'record-1',
    ]);
    expect(result.current.dataState.payments.map((payment) => payment.id)).toEqual(['payment-1']);

    await act(async () => {
      dealsDeferred.resolve({
        count: 1,
        next: null,
        previous: null,
        results: [
          {
            id: 'deal-1',
            title: 'Deal',
            clientId: 'client-1',
            status: 'open',
            createdAt: '2026-01-01T00:00:00Z',
            quotes: [],
            documents: [],
          },
        ],
      });
      clientsDeferred.resolve({ count: 0, next: null, previous: null, results: [] });
      usersDeferred.resolve([]);
      channelsDeferred.resolve([]);
      await loadPromise;
    });

    expect(result.current.dataState.statements.map((statement) => statement.id)).toEqual([
      'statement-1',
    ]);
    expect(result.current.dataState.financialRecords.map((record) => record.id)).toEqual([
      'record-1',
    ]);
    expect(result.current.dataState.payments.map((payment) => payment.id)).toEqual(['payment-1']);
  });
});
