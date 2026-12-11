import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';

import {
  APIError,
  fetchDeal,
  fetchPaymentsWithPagination,
  fetchPoliciesWithPagination,
  fetchQuotesByDeal,
  fetchTasksByDeal,
} from '../../api';
import type { FilterParams } from '../../api';
import type { Deal, Payment, Policy, Quote, Task } from '../../types';
import { formatErrorMessage } from '../../utils/formatErrorMessage';
import type { useAppData } from '../useAppData';

type RefreshDeals = ReturnType<typeof useAppData>['refreshDeals'];
type RetainDeals = ReturnType<typeof useAppData>['retainDeals'];
type UpdateAppData = ReturnType<typeof useAppData>['updateAppData'];
type AppData = Parameters<Parameters<UpdateAppData>[0]>[0];

const createDealResource = <T>() => ({
  cache: new Map<string, { loadedAt: number; data: T[] }>(),
  inFlight: new Map<string, Promise<void>>(),
});

const createDetailsSession = (signal: AbortSignal) => ({
  signal,
  tasks: createDealResource<Task>(),
  quotes: createDealResource<Quote>(),
  policies: createDealResource<Policy>(),
  payments: createDealResource<Payment>(),
});

interface RelatedLoadingState {
  signal: AbortSignal;
  requests: Map<string, Promise<void>>;
}

interface DealDetailRequest<T> {
  dealId: string;
  signal: AbortSignal;
  resource: ReturnType<typeof createDealResource<T>>;
  fetchData: () => Promise<T[]>;
  patch: (previous: AppData, data: T[]) => Partial<AppData>;
  fallbackMessage: string;
  force?: boolean;
  setLoading?: Dispatch<SetStateAction<RelatedLoadingState | null>>;
}

const isDealLoading = (state: RelatedLoadingState | null, dealId: string | null) =>
  Boolean(dealId && state && !state.signal.aborted && state.requests.has(dealId));

const invalidateDealResource = <T>(
  resource: ReturnType<typeof createDealResource<T>>,
  id?: string | null,
) => {
  if (id) {
    resource.cache.delete(id);
    resource.inFlight.delete(id);
  } else {
    resource.cache.clear();
    resource.inFlight.clear();
  }
};

const fetchAllDealPages = async <T>(
  signal: AbortSignal,
  fetchPage: (page: number) => Promise<{ results: T[]; next: string | null }>,
): Promise<T[]> => {
  const results: T[] = [];
  for (let page = 1; !signal.aborted; page += 1) {
    const payload = await fetchPage(page);
    results.push(...payload.results);
    if (!payload.next) break;
  }
  return results;
};

interface UseDealDetailsDataParams {
  deals: Deal[];
  isAuthenticated: boolean;
  effectiveSelectedDealId: string | null;
  previewDealId: string | null;
  dealFilters: FilterParams;
  refreshDeals: RefreshDeals;
  retainDeals: RetainDeals;
  getDealsSessionSignal: () => AbortSignal;
  updateAppData: UpdateAppData;
  setError: Dispatch<SetStateAction<string | null>>;
  clearSelectedDealFocus: (expectedDealId?: string) => void;
  selectDealById: (dealId: string) => void;
  openDealPreviewById: (dealId: string) => void;
}

const DEAL_DETAILS_CACHE_TTL_MS = 60_000;

export const useDealDetailsData = ({
  deals,
  isAuthenticated,
  effectiveSelectedDealId,
  previewDealId,
  dealFilters,
  refreshDeals,
  retainDeals,
  getDealsSessionSignal,
  updateAppData,
  setError,
  clearSelectedDealFocus,
  selectDealById,
  openDealPreviewById,
}: UseDealDetailsDataParams) => {
  const [dealTasksLoading, setDealTasksLoading] = useState<RelatedLoadingState | null>(null);
  const [dealQuotesLoading, setDealQuotesLoading] = useState<RelatedLoadingState | null>(null);
  const [dealAccessMessage, setDealAccessMessage] = useState<string | null>(null);

  const dealsById = useMemo(() => {
    const map = new Map<string, Deal>();
    deals.forEach((deal) => {
      map.set(deal.id, deal);
    });
    return map;
  }, [deals]);

  const dealsByIdRef = useRef(dealsById);
  dealsByIdRef.current = dealsById;
  const dealFiltersRef = useRef(dealFilters);
  dealFiltersRef.current = dealFilters;
  const selectedDealIdRef = useRef<string | null>(null);
  const previewDealIdRef = useRef<string | null>(null);
  const detailsSessionRef = useRef<ReturnType<typeof createDetailsSession> | null>(null);
  const rehydrateDealDetailsRef = useRef<(dealId: string) => Promise<void>>(async () => undefined);

  const getDetailsSession = useCallback(() => {
    const signal = getDealsSessionSignal();
    if (detailsSessionRef.current?.signal !== signal) {
      detailsSessionRef.current = createDetailsSession(signal);
    }
    return detailsSessionRef.current;
  }, [getDealsSessionSignal]);

  const handleDealDetailLoadError = useCallback(
    (dealId: string, err: unknown, fallbackMessage: string) => {
      if (err instanceof APIError && (err.status === 403 || err.status === 404)) {
        if (selectedDealIdRef.current === dealId || previewDealIdRef.current === dealId) {
          clearSelectedDealFocus(dealId);
          setDealAccessMessage(
            err.status === 403 ? 'Нет доступа к выбранной сделке.' : 'Выбранная сделка не найдена.',
          );
        }
        return;
      }
      setError(formatErrorMessage(err, fallbackMessage));
    },
    [clearSelectedDealFocus, setError],
  );

  const loadDealDetail = useCallback(
    async <T>({
      dealId,
      signal,
      resource,
      fetchData,
      patch,
      fallbackMessage,
      force,
      setLoading,
    }: DealDetailRequest<T>) => {
      if (signal.aborted) return;
      const publish = (data: T[]) =>
        updateAppData((previous) => (signal.aborted ? {} : patch(previous, data)));
      const cached = resource.cache.get(dealId);
      if (!force && cached && Date.now() - cached.loadedAt < DEAL_DETAILS_CACHE_TTL_MS) {
        publish(cached.data);
        return;
      }

      const existing = resource.inFlight.get(dealId);
      if (existing) return existing;

      const current = () => !signal.aborted && resource.inFlight.get(dealId) === request;
      const response = (async () => fetchData())();
      const request: Promise<void> = response
        .then((data) => {
          if (!current()) return;
          resource.cache.set(dealId, { loadedAt: Date.now(), data });
          publish(data);
        })
        .catch((err) => {
          if (current()) handleDealDetailLoadError(dealId, err, fallbackMessage);
        })
        .finally(() => {
          if (resource.inFlight.get(dealId) === request) resource.inFlight.delete(dealId);
          setLoading?.((previous) => {
            if (previous?.signal !== signal || previous.requests.get(dealId) !== request) {
              return previous;
            }
            const requests = new Map(previous.requests);
            requests.delete(dealId);
            return { signal, requests };
          });
        });
      resource.inFlight.set(dealId, request);
      setLoading?.((previous) => {
        if (signal.aborted) return previous;
        const requests = new Map(previous?.signal === signal ? previous.requests : undefined);
        requests.set(dealId, request);
        return { signal, requests };
      });
      return request;
    },
    [handleDealDetailLoadError, updateAppData],
  );

  const invalidateDealTasksCache = useCallback(
    (dealId?: string | null) => invalidateDealResource(getDetailsSession().tasks, dealId),
    [getDetailsSession],
  );
  const invalidateDealQuotesCache = useCallback(
    (dealId?: string | null) => invalidateDealResource(getDetailsSession().quotes, dealId),
    [getDetailsSession],
  );
  const invalidateDealPoliciesCache = useCallback(
    (dealId?: string | null) => invalidateDealResource(getDetailsSession().policies, dealId),
    [getDetailsSession],
  );
  const invalidateDealPaymentsCache = useCallback(
    (dealId?: string | null) => invalidateDealResource(getDetailsSession().payments, dealId),
    [getDetailsSession],
  );

  const cacheDealQuotes = useCallback(
    (dealId: string, quotes: Quote[]) => {
      getDetailsSession().quotes.cache.set(dealId, {
        loadedAt: Date.now(),
        data: quotes,
      });
    },
    [getDetailsSession],
  );

  const mergeDealWithHydratedQuotes = useCallback(
    (incomingDeal: Deal, existingDeal?: Deal | null): Deal => {
      if (incomingDeal.quotes.length > 0) {
        cacheDealQuotes(incomingDeal.id, incomingDeal.quotes);
        return incomingDeal;
      }

      const cachedQuotes = getDetailsSession().quotes.cache.get(incomingDeal.id)?.data;
      const preservedQuotes = cachedQuotes ?? existingDeal?.quotes;
      if (preservedQuotes && preservedQuotes.length > 0) {
        return { ...incomingDeal, quotes: preservedQuotes };
      }

      return incomingDeal;
    },
    [cacheDealQuotes, getDetailsSession],
  );

  const restoreDealsQuotesFromCache = useCallback(
    (dealIds?: string[]) => {
      const { signal, quotes } = getDetailsSession();
      updateAppData((prev) => {
        if (signal.aborted) return {};
        let hasChanges = false;
        const targetIds = dealIds ? new Set(dealIds) : null;
        const nextDeals = prev.deals.map((deal) => {
          if (targetIds && !targetIds.has(deal.id)) {
            return deal;
          }
          if (deal.quotes.length > 0) {
            return deal;
          }

          const cachedQuotes = quotes.cache.get(deal.id)?.data;
          if (!cachedQuotes || cachedQuotes.length === 0) {
            return deal;
          }

          hasChanges = true;
          return { ...deal, quotes: cachedQuotes };
        });

        if (!hasChanges) {
          return {};
        }

        return { deals: nextDeals };
      });
    },
    [getDetailsSession, updateAppData],
  );

  const loadDealPolicies = useCallback(
    (dealId: string, options?: { force?: boolean }) => {
      const { signal, policies } = getDetailsSession();
      return loadDealDetail({
        dealId,
        signal,
        resource: policies,
        force: options?.force,
        fetchData: () =>
          fetchAllDealPages(signal, (page) =>
            fetchPoliciesWithPagination({ deal: dealId, page, page_size: 100 }),
          ),
        patch: (prev, dealPolicies) => ({
          policies: [
            ...prev.policies.filter((policy) => policy.dealId !== dealId),
            ...dealPolicies,
          ],
        }),
        fallbackMessage: 'Error loading policies for the deal',
      });
    },
    [getDetailsSession, loadDealDetail],
  );

  const loadDealPayments = useCallback(
    (dealId: string, options?: { force?: boolean }) => {
      const { signal, payments } = getDetailsSession();
      return loadDealDetail({
        dealId,
        signal,
        resource: payments,
        force: options?.force,
        fetchData: () =>
          fetchAllDealPages(signal, (page) =>
            fetchPaymentsWithPagination({
              deal: dealId,
              include_financial_records: true,
              page,
              page_size: 100,
            }),
          ),
        patch: (prev, dealPayments) => {
          const dealPolicyIds = new Set(
            prev.policies.filter((policy) => policy.dealId === dealId).map((policy) => policy.id),
          );
          const paymentIdsToReplace = new Set(
            prev.payments
              .filter(
                (payment) =>
                  payment.dealId === dealId ||
                  (payment.policyId ? dealPolicyIds.has(payment.policyId) : false),
              )
              .map((payment) => payment.id),
          );
          const fetchedRecords = dealPayments.flatMap((payment) => payment.financialRecords ?? []);
          return {
            payments: [
              ...prev.payments.filter((payment) => !paymentIdsToReplace.has(payment.id)),
              ...dealPayments,
            ],
            financialRecords: [
              ...prev.financialRecords.filter(
                (record) => !paymentIdsToReplace.has(record.paymentId),
              ),
              ...fetchedRecords,
            ],
          };
        },
        fallbackMessage: 'Error loading payments for the deal',
      });
    },
    [getDetailsSession, loadDealDetail],
  );

  const refreshFilteredDeals = useCallback<RefreshDeals>(
    async (filters, options) => {
      const session = getDealsSessionSignal();
      const results = await refreshDeals(filters, options);
      if (!session.aborted) restoreDealsQuotesFromCache();
      return results;
    },
    [getDealsSessionSignal, refreshDeals, restoreDealsQuotesFromCache],
  );

  const refreshCurrentDeals = useCallback(
    () => refreshFilteredDeals(dealFiltersRef.current, { force: true }),
    [refreshFilteredDeals],
  );

  const syncDealsByIds = useCallback(
    async (dealIds: (string | null | undefined)[]) => {
      const session = getDealsSessionSignal();
      const normalizedIds = Array.from(new Set(dealIds.filter((id): id is string => Boolean(id))));
      const fetchedDeals = await Promise.all(normalizedIds.map((dealId) => fetchDeal(dealId)));
      if (session.aborted) return;
      retainDeals(
        fetchedDeals.map((deal) =>
          mergeDealWithHydratedQuotes(deal, dealsByIdRef.current.get(deal.id)),
        ),
      );
    },
    [getDealsSessionSignal, mergeDealWithHydratedQuotes, retainDeals],
  );

  const selectedDeal = effectiveSelectedDealId ? dealsById.get(effectiveSelectedDealId) : undefined;
  const previewDeal = previewDealId ? dealsById.get(previewDealId) : undefined;
  useEffect(() => {
    if (!isAuthenticated) return;
    const session = getDealsSessionSignal();

    const openDeals = new Map([
      [effectiveSelectedDealId, selectedDeal],
      [previewDealId, previewDeal],
    ]);
    let current = true;
    const knownDeals: Deal[] = [];
    openDeals.forEach((deal, id) => {
      if (!id) return;
      if (deal) {
        knownDeals.push(deal);
        return;
      }
      void fetchDeal(id)
        .then((loaded) => {
          if (current && !session.aborted) retainDeals([mergeDealWithHydratedQuotes(loaded)]);
        })
        .catch((err) => {
          if (!current || session.aborted) return;
          const message =
            err instanceof APIError && err.status === 403
              ? 'Нет доступа к выбранной сделке.'
              : err instanceof APIError && err.status === 404
                ? 'Выбранная сделка не найдена.'
                : formatErrorMessage(err, 'Не удалось загрузить сделку');
          clearSelectedDealFocus(id);
          setDealAccessMessage(message);
          setError(message);
        });
    });
    retainDeals(knownDeals);
    return () => {
      current = false;
    };
  }, [
    clearSelectedDealFocus,
    effectiveSelectedDealId,
    getDealsSessionSignal,
    isAuthenticated,
    mergeDealWithHydratedQuotes,
    previewDeal,
    previewDealId,
    retainDeals,
    selectedDeal,
    setError,
  ]);

  const handleSelectDeal = useCallback(
    (dealId: string) => {
      setDealAccessMessage(null);
      selectDealById(dealId);
    },
    [selectDealById],
  );

  const handleOpenDealPreview = useCallback(
    (dealId: string) => {
      setDealAccessMessage(null);
      openDealPreviewById(dealId);
    },
    [openDealPreviewById],
  );

  const handleRefreshSelectedDeal = useCallback(
    async (dealId: string) => {
      const session = getDealsSessionSignal();
      await syncDealsByIds([dealId]);
      if (session.aborted) return;
      await refreshCurrentDeals();
      if (!session.aborted) await rehydrateDealDetailsRef.current(dealId);
    },
    [getDealsSessionSignal, refreshCurrentDeals, syncDealsByIds],
  );

  const handleRefreshDealsList = useCallback(async () => {
    await refreshCurrentDeals().catch(() => undefined);
  }, [refreshCurrentDeals]);

  useEffect(() => {
    selectedDealIdRef.current = effectiveSelectedDealId;
  }, [effectiveSelectedDealId]);

  useEffect(() => {
    previewDealIdRef.current = previewDealId;
  }, [previewDealId]);

  const loadDealTasks = useCallback(
    (dealId: string) => {
      const { signal, tasks } = getDetailsSession();
      return loadDealDetail({
        dealId,
        signal,
        resource: tasks,
        fetchData: () => fetchTasksByDeal(dealId, { showDeleted: true }),
        patch: (prev, dealTasks) => ({
          tasks: [...prev.tasks.filter((task) => task.dealId !== dealId), ...dealTasks],
        }),
        fallbackMessage: 'Error loading tasks for the deal',
        setLoading: setDealTasksLoading,
      });
    },
    [getDetailsSession, loadDealDetail],
  );

  const loadDealQuotes = useCallback(
    (dealId: string) => {
      const { signal, quotes } = getDetailsSession();
      return loadDealDetail({
        dealId,
        signal,
        resource: quotes,
        fetchData: async () => {
          const dealQuotes = await fetchQuotesByDeal(dealId, { showDeleted: true });
          return dealQuotes.filter((quote) => quote.dealId === dealId);
        },
        patch: (prev, dealQuotes) => ({
          deals: prev.deals.map((deal) =>
            deal.id === dealId ? { ...deal, quotes: dealQuotes } : deal,
          ),
        }),
        fallbackMessage: 'Error loading quotes for the deal',
        setLoading: setDealQuotesLoading,
      });
    },
    [getDetailsSession, loadDealDetail],
  );

  useEffect(() => {
    rehydrateDealDetailsRef.current = async (dealId: string) => {
      await Promise.all([
        loadDealTasks(dealId),
        loadDealQuotes(dealId),
        loadDealPolicies(dealId),
        loadDealPayments(dealId),
      ]);
    };
  }, [loadDealPayments, loadDealPolicies, loadDealQuotes, loadDealTasks]);

  useEffect(() => {
    if (!effectiveSelectedDealId || !isAuthenticated) {
      return;
    }
    void loadDealTasks(effectiveSelectedDealId);
    void loadDealQuotes(effectiveSelectedDealId);
    void loadDealPolicies(effectiveSelectedDealId);
    void loadDealPayments(effectiveSelectedDealId);
  }, [
    effectiveSelectedDealId,
    isAuthenticated,
    loadDealPayments,
    loadDealPolicies,
    loadDealQuotes,
    loadDealTasks,
  ]);

  useEffect(() => {
    if (!previewDealId || !isAuthenticated || previewDealId === effectiveSelectedDealId) {
      return;
    }
    void loadDealPayments(previewDealId);
  }, [effectiveSelectedDealId, isAuthenticated, loadDealPayments, previewDealId]);

  const handleRefreshSelectedDealPolicies = useCallback(
    async (options?: { force?: boolean }) => {
      const dealId = selectedDealIdRef.current;
      if (!dealId) {
        return;
      }
      await loadDealPolicies(dealId, options);
    },
    [loadDealPolicies],
  );

  const handleRefreshPreviewDealPolicies = useCallback(
    async (options?: { force?: boolean }) => {
      const dealId = previewDealIdRef.current;
      if (!dealId) {
        return;
      }
      await loadDealPolicies(dealId, options);
    },
    [loadDealPolicies],
  );

  return {
    dealsById,
    mergeDealWithHydratedQuotes,
    invalidateDealTasksCache,
    invalidateDealQuotesCache,
    invalidateDealPoliciesCache,
    invalidateDealPaymentsCache,
    cacheDealQuotes,
    refreshFilteredDeals,
    refreshCurrentDeals,
    syncDealsByIds,
    handleSelectDeal,
    handleOpenDealPreview,
    handleRefreshSelectedDeal,
    handleRefreshDealsList,
    loadDealPolicies,
    loadDealPayments,
    loadDealTasks,
    loadDealQuotes,
    handleRefreshSelectedDealPolicies,
    handleRefreshPreviewDealPolicies,
    dealAccessMessage,
    clearDealAccessMessage: () => setDealAccessMessage(null),
    isSelectedDealTasksLoading: isDealLoading(dealTasksLoading, effectiveSelectedDealId),
    isSelectedDealQuotesLoading: isDealLoading(dealQuotesLoading, effectiveSelectedDealId),
    isPreviewDealTasksLoading: isDealLoading(dealTasksLoading, previewDealId),
    isPreviewDealQuotesLoading: isDealLoading(dealQuotesLoading, previewDealId),
  };
};
