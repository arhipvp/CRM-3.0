import { useCallback, useReducer, useRef, useState } from 'react';

import {
  DEFAULT_TASKS_API_ORDERING,
  fetchClientById,
  fetchClientsWithPagination,
  fetchDealsWithPagination,
  fetchFinancialRecordsWithPagination,
  fetchFinanceStatements,
  fetchFinanceStatementsWithPagination,
  fetchPaymentsWithPagination,
  fetchPoliciesWithPagination,
  fetchSalesChannels,
  fetchTasksWithPagination,
  fetchUsers,
} from '../api';
import type { FilterParams } from '../api';
import type {
  Client,
  Deal,
  FinancialRecord,
  Payment,
  Policy,
  SalesChannel,
  Statement,
  Task,
  User,
} from '../types';
import { formatErrorMessage } from '../utils/formatErrorMessage';

interface AppDataState {
  clients: Client[];
  deals: Deal[];
  policies: Policy[];
  salesChannels: SalesChannel[];
  payments: Payment[];
  financialRecords: FinancialRecord[];
  statements: Statement[];
  tasks: Task[];
  users: User[];
}

const DEALS_PAGE_SIZE = 20;
const POLICIES_PAGE_SIZE = 50;
const TASKS_PAGE_SIZE = 50;

const INITIAL_APP_DATA_STATE: AppDataState = {
  clients: [],
  deals: [],
  policies: [],
  salesChannels: [],
  payments: [],
  financialRecords: [],
  statements: [],
  tasks: [],
  users: [],
};

type AppDataAction =
  | { type: 'assign'; payload: Partial<AppDataState> }
  | { type: 'update'; updater: (prev: AppDataState) => Partial<AppDataState> };

const dataReducer = (state: AppDataState, action: AppDataAction): AppDataState => {
  if (action.type === 'assign') {
    return { ...state, ...action.payload };
  }
  return { ...state, ...action.updater(state) };
};

const hasFinancePayload = (payload: Partial<AppDataState>) =>
  'payments' in payload || 'financialRecords' in payload || 'statements' in payload;

const mergeStatements = (...groups: Statement[][]): Statement[] =>
  Array.from(new Map(groups.flat().map((statement) => [statement.id, statement])).values()).sort(
    (left, right) => right.createdAt.localeCompare(left.createdAt),
  );

type RefreshDealsOptions = {
  force?: boolean;
  preserveLoadedCount?: boolean;
};

interface DealsListSnapshot {
  key: string;
  results: Deal[];
  nextPage: number | null;
  loadedPages: number;
  totalCount: number;
}

interface DealsListRequest {
  key: string;
  controller: AbortController;
  promise: Promise<Deal[]>;
}

const resolveDealsFilters = (filters?: FilterParams): FilterParams => ({
  ...filters,
  ordering: filters?.ordering ?? 'next_contact_date',
});

export const buildDealsCacheKey = (filters: FilterParams): string => {
  const normalized = Object.entries(filters ?? {})
    .filter(([, value]) => value !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(normalized);
};

export const getDealsQueryKey = (filters?: FilterParams) =>
  buildDealsCacheKey(resolveDealsFilters(filters));

const getNextDealsPage = (next: string | null, currentPage: number) => {
  const query = next?.split('?')[1];
  const page = Number(new URLSearchParams(query).get('page'));
  return Number.isSafeInteger(page) && page > currentPage ? page : null;
};

const fetchDealsListPage = (filters: FilterParams, page: number, signal: AbortSignal) =>
  fetchDealsWithPagination(
    { ...filters, include: 'client_active_deals_count', page, page_size: DEALS_PAGE_SIZE },
    { embed: 'none', signal },
  );

export const useAppData = () => {
  const [dataState, dispatch] = useReducer(dataReducer, INITIAL_APP_DATA_STATE);
  const dataStateRef = useRef(dataState);
  dataStateRef.current = dataState;
  const [isLoading, setIsLoading] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [isCommissionsDataLoading, setIsCommissionsDataLoading] = useState(false);
  const [hasCommissionsSnapshotLoaded, setHasCommissionsSnapshotLoaded] = useState(false);
  const [statementsPage, setStatementsPage] = useState(1);
  const [statementsTotalCount, setStatementsTotalCount] = useState(0);
  const unpaidStatementsCountRef = useRef(0);
  const [statementsHasMore, setStatementsHasMore] = useState(false);
  const [isLoadingMoreStatements, setIsLoadingMoreStatements] = useState(false);
  const [isFinanceDataLoading, setIsFinanceDataLoading] = useState(false);
  const [hasFinanceSnapshotLoaded, setHasFinanceSnapshotLoaded] = useState(false);
  const [isTasksLoading, setIsTasksLoading] = useState(false);
  const [tasksPage, setTasksPage] = useState(1);
  const [tasksTotalCount, setTasksTotalCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [policiesLoaded, setPoliciesLoaded] = useState(false);
  const [isPoliciesLoading, setIsPoliciesLoading] = useState(false);
  const [policiesList, setPoliciesList] = useState<Policy[]>([]);
  const [policiesListNextPage, setPoliciesListNextPage] = useState<number | null>(null);
  const [isPoliciesListLoading, setIsPoliciesListLoading] = useState(false);
  const [policiesListError, setPoliciesListError] = useState<string | null>(null);
  const [isLoadingMorePolicies, setIsLoadingMorePolicies] = useState(false);
  const [policiesFilters, setPoliciesFilters] = useState<FilterParams>({ ordering: '-start_date' });
  const policiesListRequestRef = useRef(0);
  const [dealsSnapshot, setDealsSnapshot] = useState<DealsListSnapshot | null>(null);
  const [dealsListStatus, setDealsListStatus] = useState({
    key: getDealsQueryKey(),
    loading: true,
    error: null as string | null,
    retryLoadMore: false,
  });
  const [isLoadingMoreDeals, setIsLoadingMoreDeals] = useState(false);
  const dealsSnapshotRef = useRef<DealsListSnapshot | null>(null);
  const dealsRefreshRef = useRef<DealsListRequest | null>(null);
  const dealsMoreRef = useRef<AbortController | null>(null);
  const dealsFiltersRef = useRef(resolveDealsFilters());
  const dealsFreshRef = useRef(false);
  const dealsSessionRef = useRef(new AbortController());
  const retainedDealIdsRef = useRef(new Set<string>());
  const commissionsRequestRef = useRef(0);
  const commissionsShowDeletedRef = useRef(false);
  const statementsMoreRequestRef = useRef<number | null>(null);
  const financeRequestRef = useRef(0);
  const tasksRequestRef = useRef(0);
  const commissionsLoadPromiseRef = useRef<Promise<void> | null>(null);
  const financeLoadPromiseRef = useRef<Promise<void> | null>(null);
  const referenceDataLoadPromiseRef = useRef<Promise<void> | null>(null);
  const clientLoadPromisesRef = useRef(new Map<string, Promise<Client>>());
  const hydratedClientIdsRef = useRef(new Set<string>());
  const financeRevisionRef = useRef(0);
  const commissionsDataLoadedRef = useRef(false);
  const financeDataLoadedRef = useRef(false);
  const referenceDataLoadedRef = useRef(false);
  const tasksLoadedRef = useRef(false);
  const tasksLoadKeyRef = useRef<string | null>(null);
  const invalidateDealsCache = useCallback(() => {
    dealsFreshRef.current = false;
  }, []);

  const setAppData = useCallback((payload: Partial<AppDataState>) => {
    if (hasFinancePayload(payload)) {
      financeRevisionRef.current += 1;
    }
    dispatch({ type: 'assign', payload });
  }, []);

  const resetDealsList = useCallback(() => {
    dealsSessionRef.current.abort();
    dealsSessionRef.current = new AbortController();
    dealsRefreshRef.current?.controller.abort();
    dealsMoreRef.current?.abort();
    dealsRefreshRef.current = null;
    dealsMoreRef.current = null;
    dealsSnapshotRef.current = null;
    dealsFiltersRef.current = resolveDealsFilters();
    dealsFreshRef.current = false;
    retainedDealIdsRef.current.clear();
    setDealsSnapshot(null);
    setDealsListStatus({
      key: getDealsQueryKey(),
      loading: true,
      error: null,
      retryLoadMore: false,
    });
    setIsLoadingMoreDeals(false);
    setAppData({ deals: [] });
  }, [setAppData]);
  const getDealsSessionSignal = useCallback(() => dealsSessionRef.current.signal, []);

  const resetPoliciesState = useCallback(() => {
    setPoliciesLoaded(false);
    setIsPoliciesLoading(false);
  }, []);

  const resetPoliciesListState = useCallback(() => {
    setPoliciesList([]);
    setPoliciesListNextPage(null);
    setIsPoliciesListLoading(false);
    setIsLoadingMorePolicies(false);
    setPoliciesListError(null);
    setPoliciesFilters({ ordering: '-start_date' });
  }, []);

  const updatePoliciesList = useCallback((updater: (prev: Policy[]) => Policy[]) => {
    setPoliciesList((prev) => updater(prev));
  }, []);

  const updateAppData = useCallback((updater: (prev: AppDataState) => Partial<AppDataState>) => {
    const preview = updater(dataStateRef.current);
    if (hasFinancePayload(preview)) {
      financeRevisionRef.current += 1;
    }
    dispatch({ type: 'update', updater });
  }, []);

  const retainDeals = useCallback(
    (deals: Deal[]) => {
      if (!deals.length) return;
      deals.forEach((deal) => retainedDealIdsRef.current.add(deal.id));
      updateAppData((prev) => {
        const byId = new Map(prev.deals.map((deal) => [deal.id, deal]));
        if (deals.every((deal) => byId.get(deal.id) === deal)) return {};
        deals.forEach((deal) => byId.set(deal.id, deal));
        return { deals: Array.from(byId.values()) };
      });
    },
    [updateAppData],
  );

  const ensureClientLoaded = useCallback(
    async (clientId: string): Promise<Client | null> => {
      const normalizedId = clientId.trim();
      if (!normalizedId) return null;

      const existing = dataStateRef.current.clients.find((client) => client.id === normalizedId);
      if (existing) return existing;

      const pending = clientLoadPromisesRef.current.get(normalizedId);
      if (pending) return pending;

      const loadPromise = fetchClientById(normalizedId)
        .then((client) => {
          hydratedClientIdsRef.current.add(client.id);
          updateAppData((prev) => {
            const exists = prev.clients.some((item) => item.id === client.id);
            return {
              clients: exists
                ? prev.clients.map((item) => (item.id === client.id ? client : item))
                : [...prev.clients, client],
            };
          });
          return client;
        })
        .finally(() => {
          clientLoadPromisesRef.current.delete(normalizedId);
        });

      clientLoadPromisesRef.current.set(normalizedId, loadPromise);
      return loadPromise;
    },
    [updateAppData],
  );

  const publishDealsList = useCallback(
    (snapshot: DealsListSnapshot, updatedDeals = snapshot.results) => {
      dealsSnapshotRef.current = snapshot;
      setDealsSnapshot(snapshot);
      updateAppData((prev) => {
        const updatedIds = new Set(updatedDeals.map((deal) => deal.id));
        const existing = new Map(prev.deals.map((deal) => [deal.id, deal]));
        const byId = new Map(
          snapshot.results.map((deal) => {
            const previous = existing.get(deal.id);
            if (!previous) return [deal.id, deal];
            if (!updatedIds.has(deal.id)) return [deal.id, previous];
            return [deal.id, { ...deal, quotes: previous.quotes, documents: previous.documents }];
          }),
        );
        retainedDealIdsRef.current.forEach((id) => {
          const retained = existing.get(id);
          if (retained && !byId.has(id)) byId.set(id, retained);
        });
        return { deals: Array.from(byId.values()) };
      });
    },
    [updateAppData],
  );

  const applyClosedDealToList = useCallback((closedDeal: Deal, filters: FilterParams) => {
    const snapshot = dealsSnapshotRef.current;
    if (snapshot?.key !== getDealsQueryKey(filters)) return;
    const previous = snapshot.results.find((deal) => deal.id === closedDeal.id);
    if (!previous) return;

    const wasActive =
      !previous.deletedAt && previous.status !== 'won' && previous.status !== 'lost';
    const results = snapshot.results.flatMap((deal) => {
      if (deal.id === closedDeal.id && !filters.show_closed) return [];
      const current = deal.id === closedDeal.id ? { ...deal, ...closedDeal } : deal;
      const count = deal.clientActiveDealsCount;
      return wasActive && count !== undefined && deal.clientId === previous.clientId
        ? [{ ...current, clientActiveDealsCount: Math.max(0, count - 1) }]
        : [current];
    });
    const updated = {
      ...snapshot,
      results,
      totalCount: Math.max(0, snapshot.totalCount - (filters.show_closed ? 0 : 1)),
    };
    dealsSnapshotRef.current = updated;
    dealsFreshRef.current = false;
    setDealsSnapshot(updated);
  }, []);

  const refreshDeals = useCallback(
    (filters?: FilterParams, options?: RefreshDealsOptions): Promise<Deal[]> => {
      const resolvedFilters = resolveDealsFilters(filters);
      const key = buildDealsCacheKey(resolvedFilters);
      const previous = dealsSnapshotRef.current;
      const sameQuery = key === buildDealsCacheKey(dealsFiltersRef.current);
      const pending = dealsRefreshRef.current;
      if (!options?.force && pending?.key === key) return pending.promise;
      if (!options?.force && !pending && previous?.key === key && dealsFreshRef.current) {
        return Promise.resolve(previous.results);
      }

      pending?.controller.abort();
      dealsMoreRef.current?.abort();
      dealsMoreRef.current = null;
      dealsFiltersRef.current = resolvedFilters;
      dealsFreshRef.current = false;
      setIsLoadingMoreDeals(false);
      setDealsListStatus({ key, loading: true, error: null, retryLoadMore: false });
      const controller = new AbortController();
      const targetPages =
        sameQuery && previous?.key === key && options?.preserveLoadedCount !== false
          ? previous.loadedPages
          : 1;

      const promise = (async () => {
        try {
          const byId = new Map<string, Deal>();
          let nextPage: number | null = 1;
          let totalCount = 0;
          let loadedPages = 0;
          while (nextPage !== null && loadedPages < targetPages) {
            const page: number = nextPage;
            const payload = await fetchDealsListPage(resolvedFilters, page, controller.signal);
            if (controller.signal.aborted) return [];
            payload.results.forEach((deal) => byId.set(deal.id, deal));
            totalCount = payload.count;
            nextPage = getNextDealsPage(payload.next, page);
            loadedPages += 1;
          }
          const results = Array.from(byId.values());
          dealsFreshRef.current = true;
          publishDealsList({ key, results, nextPage, loadedPages, totalCount });
          setDealsListStatus({ key, loading: false, error: null, retryLoadMore: false });
          return results;
        } catch (err) {
          if (controller.signal.aborted) return [];
          setDealsListStatus({
            key,
            loading: false,
            error: formatErrorMessage(err, 'Не удалось загрузить список сделок'),
            retryLoadMore: false,
          });
          throw err;
        } finally {
          if (dealsRefreshRef.current?.controller === controller) dealsRefreshRef.current = null;
        }
      })();
      dealsRefreshRef.current = { key, controller, promise };
      return promise;
    },
    [publishDealsList],
  );

  const loadMoreDeals = useCallback(async () => {
    const snapshot = dealsSnapshotRef.current;
    const filters = dealsFiltersRef.current;
    if (
      !snapshot?.nextPage ||
      snapshot.key !== buildDealsCacheKey(filters) ||
      dealsRefreshRef.current ||
      dealsMoreRef.current
    ) {
      return;
    }

    const page = snapshot.nextPage;
    const controller = new AbortController();
    dealsMoreRef.current = controller;
    setIsLoadingMoreDeals(true);
    setDealsListStatus({ key: snapshot.key, loading: false, error: null, retryLoadMore: false });
    try {
      const payload = await fetchDealsListPage(filters, page, controller.signal);
      if (controller.signal.aborted) return;
      const byId = new Map(snapshot.results.map((deal) => [deal.id, deal]));
      payload.results.forEach((deal) => byId.set(deal.id, deal));
      publishDealsList(
        {
          ...snapshot,
          results: Array.from(byId.values()),
          nextPage: getNextDealsPage(payload.next, page),
          loadedPages: snapshot.loadedPages + 1,
          totalCount: payload.count,
        },
        payload.results,
      );
    } catch (err) {
      if (!controller.signal.aborted) {
        setDealsListStatus({
          key: snapshot.key,
          loading: false,
          error: formatErrorMessage(err, 'Не удалось загрузить следующую страницу сделок'),
          retryLoadMore: true,
        });
      }
    } finally {
      if (dealsMoreRef.current === controller) {
        dealsMoreRef.current = null;
        setIsLoadingMoreDeals(false);
      }
    }
  }, [publishDealsList]);

  const refreshPolicies = useCallback(
    async (options?: { force?: boolean }) => {
      const force = options?.force ?? false;
      if (policiesLoaded && !force) {
        return;
      }
      if (isPoliciesLoading) {
        return;
      }
      setIsPoliciesLoading(true);
      try {
        const PAGE_SIZE = 200;
        let page = 1;
        const retrieved: Policy[] = [];

        while (true) {
          const payload = await fetchPoliciesWithPagination({ page, page_size: PAGE_SIZE });
          retrieved.push(...payload.results);
          if (!payload.next) {
            break;
          }
          page += 1;
        }

        setAppData({ policies: retrieved });
        setPoliciesLoaded(true);
      } finally {
        setIsPoliciesLoading(false);
      }
    },
    [isPoliciesLoading, policiesLoaded, setAppData],
  );

  const normalizePolicyOrdering = (value?: string) => {
    if (!value) {
      return value;
    }
    const mapping: Record<string, string> = {
      startDate: 'start_date',
      '-startDate': '-start_date',
      endDate: 'end_date',
      '-endDate': '-end_date',
      client__name: 'client',
      '-client__name': '-client',
    };
    return mapping[value] ?? value;
  };

  const refreshPoliciesList = useCallback(
    async (filters?: FilterParams) => {
      setIsPoliciesListLoading(true);
      setPoliciesListError(null);
      setError(null);
      policiesListRequestRef.current += 1;
      const requestId = policiesListRequestRef.current;
      const resolvedFilters: FilterParams = {
        ordering: '-start_date',
        ...(filters ?? {}),
      };
      const normalizedOrdering = normalizePolicyOrdering(
        resolvedFilters.ordering as string | undefined,
      );
      if (normalizedOrdering) {
        resolvedFilters.ordering = normalizedOrdering;
      } else {
        delete resolvedFilters.ordering;
      }
      try {
        const payload = await fetchPoliciesWithPagination(
          {
            ...resolvedFilters,
            page: 1,
            page_size: POLICIES_PAGE_SIZE,
          },
          { includeKpi: true },
        );
        if (policiesListRequestRef.current !== requestId) {
          return;
        }
        setPoliciesList(payload.results);
        setPoliciesListNextPage(payload.next ? 2 : null);
        setPoliciesFilters(resolvedFilters);
        return payload.kpi;
      } catch (err) {
        const message = formatErrorMessage(
          err,
          '\u041e\u0448\u0438\u0431\u043a\u0430 \u043f\u0440\u0438 \u0437\u0430\u0433\u0440\u0443\u0437\u043a\u0435 \u043f\u043e\u043b\u0438\u0441\u043e\u0432',
        );
        setPoliciesListError(message);
        setError(message);
        throw err;
      } finally {
        if (policiesListRequestRef.current === requestId) {
          setIsPoliciesListLoading(false);
        }
      }
    },
    [setError],
  );

  const loadMorePolicies = useCallback(async () => {
    if (!policiesListNextPage || isLoadingMorePolicies) {
      return;
    }
    setIsLoadingMorePolicies(true);
    setError(null);
    const requestId = policiesListRequestRef.current;
    try {
      const payload = await fetchPoliciesWithPagination({
        ...policiesFilters,
        page: policiesListNextPage,
        page_size: POLICIES_PAGE_SIZE,
      });
      if (policiesListRequestRef.current !== requestId) {
        return;
      }
      setPoliciesList((prev) => [...prev, ...payload.results]);
      setPoliciesListNextPage(payload.next ? policiesListNextPage + 1 : null);
    } catch (err) {
      setError(
        formatErrorMessage(
          err,
          '\u041e\u0448\u0438\u0431\u043a\u0430 \u043f\u0440\u0438 \u0437\u0430\u0433\u0440\u0443\u0437\u043a\u0435 \u043f\u043e\u043b\u0438\u0441\u043e\u0432',
        ),
      );
      throw err;
    } finally {
      setIsLoadingMorePolicies(false);
    }
  }, [isLoadingMorePolicies, policiesFilters, policiesListNextPage, setError]);

  const fetchFinancePage = useCallback(async () => {
    const pageSize = 100;
    const [paymentsPayload, recordsPayload] = await Promise.all([
      fetchPaymentsWithPagination({ page: 1, page_size: pageSize }),
      fetchFinancialRecordsWithPagination({ page: 1, page_size: pageSize }),
    ]);
    const recordsByPayment = new Map<string, FinancialRecord[]>();
    recordsPayload.results.forEach((record) => {
      const records = recordsByPayment.get(record.paymentId) ?? [];
      records.push(record);
      recordsByPayment.set(record.paymentId, records);
    });
    return {
      payments: paymentsPayload.results.map((payment) => ({
        ...payment,
        financialRecords: recordsByPayment.get(payment.id) ?? [],
      })),
      financialRecords: recordsPayload.results,
    };
  }, []);

  const ensureReferenceData = useCallback(
    async (options?: { force?: boolean }) => {
      const force = options?.force ?? false;
      if (referenceDataLoadedRef.current && !force) {
        return;
      }
      if (referenceDataLoadPromiseRef.current) {
        return referenceDataLoadPromiseRef.current;
      }
      const loadPromise = (async () => {
        try {
          const [clientsPayload, users, salesChannels] = await Promise.all([
            fetchClientsWithPagination({ page: 1, page_size: 100 }),
            fetchUsers(),
            fetchSalesChannels(),
          ]);
          updateAppData((prev) => {
            const pageClientIds = new Set(clientsPayload.results.map((client) => client.id));
            const hydratedClients = prev.clients.filter(
              (client) =>
                hydratedClientIdsRef.current.has(client.id) && !pageClientIds.has(client.id),
            );
            return {
              clients: [...clientsPayload.results, ...hydratedClients],
              users,
              salesChannels,
            };
          });
          referenceDataLoadedRef.current = true;
        } finally {
          referenceDataLoadPromiseRef.current = null;
        }
      })();
      referenceDataLoadPromiseRef.current = loadPromise;
      return loadPromise;
    },
    [updateAppData],
  );

  const ensureSalesChannelsLoaded = useCallback(async () => {
    if (dataStateRef.current.salesChannels.length) return;
    const salesChannels = await fetchSalesChannels();
    setAppData({ salesChannels });
  }, [setAppData]);

  const loadData = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    resetDealsList();
    commissionsDataLoadedRef.current = false;
    financeDataLoadedRef.current = false;
    setIsCommissionsDataLoading(false);
    setHasCommissionsSnapshotLoaded(false);
    setHasFinanceSnapshotLoaded(false);
    tasksRequestRef.current += 1;
    tasksLoadedRef.current = false;
    tasksLoadKeyRef.current = null;
    setIsTasksLoading(false);
    try {
      await refreshDeals(undefined, { force: true });
    } catch (err) {
      setError(
        formatErrorMessage(
          err,
          '\u041e\u0448\u0438\u0431\u043a\u0430 \u043f\u0440\u0438 \u0437\u0430\u0433\u0440\u0443\u0437\u043a\u0435 \u0434\u0430\u043d\u043d\u044b\u0445 \u0441 backend',
        ),
      );
      throw err;
    } finally {
      setIsLoading(false);
    }
  }, [refreshDeals, resetDealsList]);

  const ensureCommissionsDataLoaded = useCallback(
    async (options?: { force?: boolean; showDeleted?: boolean }) => {
      const force = options?.force ?? false;
      const showDeleted = options?.showDeleted ?? commissionsShowDeletedRef.current;
      const filterChanged = showDeleted !== commissionsShowDeletedRef.current;
      if (commissionsDataLoadedRef.current && !force && !filterChanged) {
        return;
      }
      if (commissionsLoadPromiseRef.current && !filterChanged && !force) {
        return commissionsLoadPromiseRef.current;
      }
      commissionsShowDeletedRef.current = showDeleted;
      commissionsRequestRef.current += 1;
      const requestId = commissionsRequestRef.current;
      statementsMoreRequestRef.current = null;
      setIsLoadingMoreStatements(false);
      setStatementsHasMore(false);
      if (filterChanged) {
        commissionsDataLoadedRef.current = false;
        setHasCommissionsSnapshotLoaded(false);
        setStatementsPage(1);
        setStatementsTotalCount(0);
        setAppData({ statements: [] });
      }
      setIsCommissionsDataLoading(true);
      const loadPromise = (async () => {
        try {
          while (commissionsRequestRef.current === requestId) {
            const startedRevision = financeRevisionRef.current;
            const [unpaidStatements, statementsPageData] = await Promise.all([
              fetchFinanceStatements({ paid: false, show_deleted: showDeleted }),
              fetchFinanceStatementsWithPagination({
                page: 1,
                paid: true,
                show_deleted: showDeleted,
              }),
            ]);
            if (commissionsRequestRef.current !== requestId) {
              return;
            }
            if (financeRevisionRef.current !== startedRevision) {
              continue;
            }
            setAppData({
              statements: mergeStatements(unpaidStatements, statementsPageData.results),
            });
            unpaidStatementsCountRef.current = unpaidStatements.length;
            setStatementsPage(1);
            setStatementsTotalCount(unpaidStatements.length + statementsPageData.count);
            setStatementsHasMore(Boolean(statementsPageData.next));
            commissionsDataLoadedRef.current = true;
            setHasCommissionsSnapshotLoaded(true);
            return;
          }
        } catch (err) {
          if (commissionsRequestRef.current !== requestId) {
            return;
          }
          setError(formatErrorMessage(err, 'Ошибка при загрузке данных раздела комиссий'));
          throw err;
        } finally {
          if (commissionsRequestRef.current === requestId) {
            commissionsLoadPromiseRef.current = null;
            setIsCommissionsDataLoading(false);
          }
        }
      })();
      commissionsLoadPromiseRef.current = loadPromise;
      return loadPromise;
    },
    [setAppData, setError],
  );

  const loadMoreStatements = useCallback(async () => {
    if (!statementsHasMore || isCommissionsDataLoading || statementsMoreRequestRef.current !== null)
      return;
    const requestId = commissionsRequestRef.current;
    statementsMoreRequestRef.current = requestId;
    setIsLoadingMoreStatements(true);
    try {
      const nextPage = statementsPage + 1;
      const payload = await fetchFinanceStatementsWithPagination({
        page: nextPage,
        paid: true,
        show_deleted: commissionsShowDeletedRef.current,
      });
      if (commissionsRequestRef.current !== requestId) return;
      const existingStatementIds = new Set(
        dataStateRef.current.statements.map((statement) => statement.id),
      );
      setAppData({
        statements: mergeStatements(
          dataStateRef.current.statements,
          payload.results.filter((statement) => !existingStatementIds.has(statement.id)),
        ),
      });
      setStatementsPage(nextPage);
      setStatementsTotalCount(unpaidStatementsCountRef.current + payload.count);
      setStatementsHasMore(Boolean(payload.next));
    } catch (err) {
      if (commissionsRequestRef.current !== requestId) return;
      throw err;
    } finally {
      if (statementsMoreRequestRef.current === requestId) {
        statementsMoreRequestRef.current = null;
        setIsLoadingMoreStatements(false);
      }
    }
  }, [isCommissionsDataLoading, setAppData, statementsHasMore, statementsPage]);

  const ensureFullFinanceSnapshotLoaded = useCallback(
    async (options?: { force?: boolean }) => {
      const force = options?.force ?? false;
      if (financeDataLoadedRef.current && !force) {
        return;
      }
      if (financeLoadPromiseRef.current && !force) {
        return financeLoadPromiseRef.current;
      }
      financeRequestRef.current += 1;
      const requestId = financeRequestRef.current;
      setIsFinanceDataLoading(true);
      const loadPromise = (async () => {
        try {
          while (financeRequestRef.current === requestId) {
            const startedRevision = financeRevisionRef.current;
            const financePage = await fetchFinancePage();
            if (financeRequestRef.current !== requestId) {
              return;
            }
            if (financeRevisionRef.current !== startedRevision) {
              if (force) continue;
              return;
            }
            setAppData({
              payments: financePage.payments,
              financialRecords: financePage.financialRecords,
            });
            financeDataLoadedRef.current = true;
            setHasFinanceSnapshotLoaded(true);
            return;
          }
        } catch (err) {
          if (financeRequestRef.current !== requestId) {
            return;
          }
          setError(
            formatErrorMessage(
              err,
              '\u041e\u0448\u0438\u0431\u043a\u0430 \u043f\u0440\u0438 \u0437\u0430\u0433\u0440\u0443\u0437\u043a\u0435 \u0444\u0438\u043d\u0430\u043d\u0441\u043e\u0432\u044b\u0445 \u0434\u0430\u043d\u043d\u044b\u0445',
            ),
          );
          throw err;
        } finally {
          if (financeRequestRef.current === requestId) {
            financeLoadPromiseRef.current = null;
            setIsFinanceDataLoading(false);
          }
        }
      })();
      financeLoadPromiseRef.current = loadPromise;
      return loadPromise;
    },
    [fetchFinancePage, setAppData, setError],
  );

  const ensureFinanceDataLoaded = useCallback(
    async (options?: { force?: boolean }) => {
      await ensureFullFinanceSnapshotLoaded(options);
    },
    [ensureFullFinanceSnapshotLoaded],
  );

  const ensureTasksLoaded = useCallback(
    async (options?: {
      force?: boolean;
      showDeleted?: boolean;
      activeOnly?: boolean;
      ordering?: string;
      page?: number;
      pageSize?: number;
      search?: string;
      status?: string;
      priority?: string;
      assignee?: string;
    }) => {
      const force = options?.force ?? false;
      const showDeleted = options?.showDeleted ?? false;
      const activeOnly = options?.activeOnly ?? true;
      const ordering = options?.ordering ?? DEFAULT_TASKS_API_ORDERING;
      const page = options?.page ?? 1;
      const pageSize = options?.pageSize ?? TASKS_PAGE_SIZE;
      const search = options?.search?.trim() || undefined;
      const status = options?.status || undefined;
      const priority = options?.priority || undefined;
      const assignee = options?.assignee || undefined;
      const loadKey = JSON.stringify({
        showDeleted,
        activeOnly,
        ordering,
        page,
        pageSize,
        search,
        status,
        priority,
        assignee,
      });
      if (tasksLoadedRef.current && tasksLoadKeyRef.current === loadKey && !force) {
        return;
      }
      tasksRequestRef.current += 1;
      const requestId = tasksRequestRef.current;
      setIsTasksLoading(true);
      try {
        const payload = await fetchTasksWithPagination({
          ordering,
          show_deleted: showDeleted,
          active_only: activeOnly,
          page,
          page_size: pageSize,
          search,
          status,
          priority,
          assignee,
        });
        if (tasksRequestRef.current !== requestId) {
          return;
        }
        setAppData({ tasks: payload.results });
        setTasksPage(page);
        setTasksTotalCount(payload.count);
        tasksLoadedRef.current = true;
        tasksLoadKeyRef.current = loadKey;
      } catch (err) {
        if (tasksRequestRef.current !== requestId) {
          return;
        }
        setError(
          formatErrorMessage(
            err,
            '\u041e\u0448\u0438\u0431\u043a\u0430 \u043f\u0440\u0438 \u0437\u0430\u0433\u0440\u0443\u0437\u043a\u0435 \u0437\u0430\u0434\u0430\u0447',
          ),
        );
        throw err;
      } finally {
        if (tasksRequestRef.current === requestId) {
          setIsTasksLoading(false);
        }
      }
    },
    [setAppData, setError],
  );

  const policiesHasMore = Boolean(policiesListNextPage);

  return {
    dataState,
    loadData,
    ensureReferenceData,
    ensureSalesChannelsLoaded,
    ensureClientLoaded,
    ensureCommissionsDataLoaded,
    ensureFinanceDataLoaded,
    ensureTasksLoaded,
    refreshDeals,
    applyClosedDealToList,
    invalidateDealsCache,
    refreshPolicies,
    refreshPoliciesList,
    policiesFilters,
    updatePoliciesList,
    updateAppData,
    retainDeals,
    setAppData,
    resetDealsList,
    getDealsSessionSignal,
    resetPoliciesState,
    resetPoliciesListState,
    loadMoreDeals,
    dealsHasMore: Boolean(dealsSnapshot?.nextPage),
    dealsTotalCount: dealsSnapshot?.totalCount ?? 0,
    dealsList: dealsSnapshot?.results ?? [],
    dealsListKey: dealsSnapshot?.key ?? null,
    dealsListStatusKey: dealsListStatus.key,
    isDealsListLoading: dealsListStatus.loading,
    dealsListError: dealsListStatus.error,
    shouldRetryLoadingMoreDeals: dealsListStatus.retryLoadMore,
    policiesList,
    policiesListError,
    loadMorePolicies,
    policiesHasMore,
    isPoliciesListLoading,
    isLoadingMorePolicies,
    isPoliciesLoading,
    isLoading,
    isCommissionsDataLoading,
    hasCommissionsSnapshotLoaded,
    isFinanceDataLoading,
    hasFinanceSnapshotLoaded,
    isTasksLoading,
    tasksPage,
    tasksTotalCount,
    statementsTotalCount,
    statementsHasMore,
    isLoadingMoreStatements,
    loadMoreStatements,
    isSyncing,
    setIsSyncing,
    error,
    setError,
    isLoadingMoreDeals,
  };
};
