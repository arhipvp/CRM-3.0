import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import AppContent from '../AppContent';
import {
  APIError,
  createDeal,
  fetchQuotesByDeal,
  fetchTasksByDeal,
  updateDeal,
  updateTask,
} from '../api';
import type { Deal, Policy, Task } from '../types';

type AppData = ReturnType<typeof import('../hooks/useAppData').useAppData>;

vi.mock('../contexts/NotificationContext', () => ({
  useNotification: () => ({
    addNotification: vi.fn(),
    notifications: [],
    removeNotification: vi.fn(),
  }),
}));

vi.mock('../hooks/useConfirm', () => ({
  useConfirm: () => ({
    confirm: vi.fn().mockResolvedValue(true),
    ConfirmDialogRenderer: () => null,
  }),
}));

const authStateMock = vi.hoisted(() => ({
  authLoading: false,
  currentUser: { id: 'user-1', username: 'Tester', roles: ['Admin'] },
  isAuthenticated: true,
}));

vi.mock('../hooks/useAuthBootstrap', () => ({
  useAuthBootstrap: () => ({
    authLoading: authStateMock.authLoading,
    currentUser: authStateMock.currentUser,
    handleLoginSuccess: vi.fn(),
    isAuthenticated: authStateMock.isAuthenticated,
    setCurrentUser: vi.fn(),
    setIsAuthenticated: vi.fn(),
  }),
}));

const appDataMock = vi.hoisted(() => ({
  clients: [] as Array<{
    id: string;
    name: string;
    createdAt: string;
    updatedAt: string;
  }>,
  deals: [] as Array<{
    id: string;
    title: string;
    clientId: string;
    status: 'open' | 'won' | 'lost' | 'on_hold';
    createdAt: string;
    quotes: [];
    documents: [];
    clientName?: string;
  }>,
  tasks: [] as Task[],
  policiesList: [] as Policy[],
}));

const refreshDealsMock = vi.hoisted(() => vi.fn<AppData['refreshDeals']>());
const invalidateDealsCacheMock = vi.hoisted(() => vi.fn());
const updateDealMock = vi.hoisted(() => vi.fn());
const setErrorMock = vi.hoisted(() => vi.fn());
const fetchDealMock = vi.hoisted(() => vi.fn());
const fetchTasksByDealMock = vi.hoisted(() => vi.fn());
const fetchQuotesByDealMock = vi.hoisted(() => vi.fn());
const createDealMock = vi.hoisted(() => vi.fn());
const ensureCommissionsDataLoadedMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const ensureFinanceDataLoadedMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const ensureReferenceDataMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const ensureClientLoadedMock = vi.hoisted(() => vi.fn().mockResolvedValue(null));

vi.mock('../hooks/useAppData', async (importOriginal) => {
  const { getDealsQueryKey } = await importOriginal<typeof import('../hooks/useAppData')>();
  return {
    getDealsQueryKey,
    useAppData() {
      const [dataState, setDataState] = React.useState<AppData['dataState']>(() => ({
        clients: appDataMock.clients,
        deals: appDataMock.deals,
        policies: appDataMock.policiesList,
        salesChannels: [],
        payments: [],
        financialRecords: [],
        statements: [],
        tasks: appDataMock.tasks,
        users: [],
      }));
      const [snapshot, setSnapshot] = React.useState(() => ({
        key: getDealsQueryKey(),
        results: dataState.deals,
      }));
      const [session] = React.useState(() => new AbortController().signal);
      const getDealsSessionSignal = React.useCallback(() => session, [session]);
      const updateAppData = React.useCallback<AppData['updateAppData']>((updater) => {
        setDataState((prev) => ({ ...prev, ...updater(prev) }));
      }, []);
      const retainDeals = React.useCallback((deals: Deal[]) => {
        if (!deals.length) return;
        setDataState((prev) => {
          const byId = new Map(prev.deals.map((deal) => [deal.id, deal]));
          if (deals.every((deal) => byId.get(deal.id) === deal)) return prev;
          deals.forEach((deal) => byId.set(deal.id, deal));
          return { ...prev, deals: Array.from(byId.values()) };
        });
      }, []);
      const refreshDeals = React.useCallback<AppData['refreshDeals']>(
        async (...args) => {
          const deals = await refreshDealsMock(...args);
          setSnapshot({ key: getDealsQueryKey(args[0]), results: deals });
          retainDeals(deals);
          return deals;
        },
        [retainDeals],
      );

      return {
        dataState,
        loadData: vi.fn(),
        ensureCommissionsDataLoaded: ensureCommissionsDataLoadedMock,
        ensureFinanceDataLoaded: ensureFinanceDataLoadedMock,
        ensureReferenceData: ensureReferenceDataMock,
        ensureClientLoaded: ensureClientLoadedMock,
        ensureTasksLoaded: vi.fn().mockResolvedValue(undefined),
        refreshDeals,
        invalidateDealsCache: invalidateDealsCacheMock,
        refreshPolicies: vi.fn().mockResolvedValue([]),
        refreshPoliciesList: vi.fn().mockResolvedValue([]),
        updateAppData,
        retainDeals,
        getDealsSessionSignal,
        setAppData: vi.fn(),
        resetDealsList: vi.fn(),
        resetPoliciesState: vi.fn(),
        resetPoliciesListState: vi.fn(),
        loadMoreDeals: vi.fn().mockResolvedValue(undefined),
        dealsHasMore: false,
        dealsList: snapshot.results,
        dealsListKey: snapshot.key,
        dealsListStatusKey: snapshot.key,
        dealsTotalCount: snapshot.results.length,
        isDealsListLoading: false,
        dealsListError: null,
        policiesList: appDataMock.policiesList,
        loadMorePolicies: vi.fn().mockResolvedValue(undefined),
        policiesHasMore: false,
        isPoliciesListLoading: false,
        isLoadingMorePolicies: false,
        isLoadingMoreDeals: false,
        isLoading: false,
        isCommissionsDataLoading: false,
        hasCommissionsSnapshotLoaded: true,
        isFinanceDataLoading: false,
        hasFinanceSnapshotLoaded: true,
        isTasksLoading: false,
        isSyncing: false,
        setIsSyncing: vi.fn(),
        error: null,
        setError: setErrorMock,
      };
    },
  };
});

vi.mock('../components/MainLayout', () => ({
  MainLayout: ({ children, topSlot }: { children: React.ReactNode; topSlot?: React.ReactNode }) => (
    <div data-testid="main-layout">
      {topSlot ? <div data-testid="top-slot">{topSlot}</div> : null}
      {children}
    </div>
  ),
}));

vi.mock('../components/app/AppRoutes', () => ({
  AppRoutes: ({
    data,
    dealsActions,
    filters,
  }: {
    data?: {
      deals?: Deal[];
      dealsList?: Deal[];
    };
    dealsActions?: {
      onPostponeDeal?: (dealId: string, data: Record<string, unknown>) => Promise<void>;
      onUpdateTask?: (taskId: string, data: { status?: string }) => Promise<void>;
      onSelectDeal?: (dealId: string) => void;
      onRefreshDealsList?: () => Promise<void>;
      selectedDealId?: string | null;
      isDealFocusCleared?: boolean;
    };
    filters?: {
      onDealSearchChange?: (value: string) => void;
      onDealSearchSubmit?: (value?: string) => void;
    };
  }) => {
    const selectedDeal = data?.deals?.find((deal) => deal.id === dealsActions?.selectedDealId);

    return (
      <div data-testid="app-routes">
        <div data-testid="selected-deal">{dealsActions?.selectedDealId ?? 'null'}</div>
        <div data-testid="selected-deal-title">{selectedDeal?.title ?? 'null'}</div>
        <div data-testid="selected-deal-quotes">
          {selectedDeal?.quotes.map((quote) => quote.id)}
        </div>
        <div data-testid="deals-list">{data?.dealsList?.map((deal) => deal.id).join(', ')}</div>
        <div data-testid="focus-cleared">{dealsActions?.isDealFocusCleared ? 'true' : 'false'}</div>
        <button
          type="button"
          onClick={() =>
            void dealsActions
              ?.onPostponeDeal?.('deal-1', {
                title: 'Сделка первая',
                description: '',
                clientId: 'client-1',
                source: null,
                nextContactDate: '2026-12-31',
                expectedClose: '2027-02-28',
              })
              .catch(() => undefined)
          }
        >
          Trigger postpone
        </button>
        <button
          type="button"
          onClick={() => void dealsActions?.onUpdateTask?.('task-1', { status: 'done' })}
        >
          Trigger task update
        </button>
        <button type="button" onClick={() => dealsActions?.onSelectDeal?.('deal-2')}>
          Select deal-2
        </button>
        <button type="button" onClick={() => dealsActions?.onSelectDeal?.('deal-1')}>
          Select deal-1
        </button>
        <button type="button" onClick={() => filters?.onDealSearchChange?.('refresh')}>
          Trigger search change
        </button>
        <button type="button" onClick={() => filters?.onDealSearchSubmit?.()}>
          Trigger search submit
        </button>
        <button type="button" onClick={() => filters?.onDealSearchSubmit?.('')}>
          Trigger search clear
        </button>
        <button type="button" onClick={() => void dealsActions?.onRefreshDealsList?.()}>
          Trigger deals refresh
        </button>
      </div>
    );
  },
}));

vi.mock('../components/app/AppModals', () => ({
  AppModals: ({
    modal,
    editingPolicy,
    handleAddDeal,
  }: {
    modal: string | null;
    editingPolicy?: { number: string } | null;
    handleAddDeal?: (data: {
      title: string;
      clientId: string;
      description?: string;
      expectedClose?: string | null;
      executorId?: string | null;
      source?: string | null;
      visibleUserIds?: string[];
    }) => Promise<void>;
  }) => (
    <div data-testid="app-modals">
      <span>{modal}</span>
      {editingPolicy && (
        <span data-testid="app-modals-editing-policy">editing-policy:{editingPolicy.number}</span>
      )}
      <button
        type="button"
        onClick={() =>
          void handleAddDeal?.({
            title: 'Новая сделка',
            clientId: 'client-1',
            description: '',
            expectedClose: null,
            executorId: null,
            source: null,
            visibleUserIds: [],
          })
        }
      >
        Trigger create deal
      </button>
    </div>
  ),
}));

vi.mock('../components/views/dealsView/DealDetailsPanel', () => ({
  DealDetailsPanel: ({ selectedDeal }: { selectedDeal?: { title?: string } | null }) => (
    <div data-testid="deal-preview-panel">{selectedDeal?.title ?? 'preview'}</div>
  ),
}));

vi.mock('../components/Modal', () => ({
  Modal: ({
    title,
    children,
  }: {
    title: string;
    children: React.ReactNode;
    onClose: () => void;
  }) => (
    <div role="dialog" aria-label={title}>
      <h2>{title}</h2>
      {children}
    </div>
  ),
}));

vi.mock('../components/forms/ClientForm', () => ({
  ClientForm: ({ initial }: { initial?: { name?: string } }) => (
    <div data-testid="client-form">{initial?.name ?? 'new-client'}</div>
  ),
}));

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    updateTask: vi
      .fn()
      .mockImplementation(async (taskId: string, payload: { status?: string }) => ({
        id: taskId,
        title: 'Task',
        status: (payload.status ?? 'todo') as
          | 'todo'
          | 'in_progress'
          | 'done'
          | 'overdue'
          | 'canceled',
        priority: 'normal' as const,
        createdAt: '2026-01-01T00:00:00Z',
      })),
    updateDeal: updateDealMock,
    createDeal: createDealMock,
    fetchDeal: fetchDealMock,
    fetchTasksByDeal: fetchTasksByDealMock,
    fetchQuotesByDeal: fetchQuotesByDealMock,
    fetchPaymentsWithPagination: async () => ({ results: [], next: null }),
    fetchPoliciesWithPagination: async () => ({ results: [], next: null }),
  };
});

const renderAppContent = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <AppContent />
    </MemoryRouter>,
  );

describe('AppContent hotkeys integration', () => {
  beforeEach(() => {
    vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('Win32');
    window.sessionStorage.clear();
    authStateMock.authLoading = false;
    authStateMock.currentUser = { id: 'user-1', username: 'Tester', roles: ['Admin'] };
    authStateMock.isAuthenticated = true;
    appDataMock.clients = [];
    appDataMock.deals = [];
    appDataMock.tasks = [];
    appDataMock.policiesList = [];
    setErrorMock.mockReset();
    vi.mocked(updateTask).mockClear();
    vi.mocked(updateDeal).mockClear();
    refreshDealsMock.mockReset();
    refreshDealsMock.mockImplementation(async () => appDataMock.deals);
    invalidateDealsCacheMock.mockReset();
    fetchDealMock.mockReset();
    fetchTasksByDealMock.mockReset();
    fetchQuotesByDealMock.mockReset();
    createDealMock.mockReset();
    ensureCommissionsDataLoadedMock.mockReset();
    ensureCommissionsDataLoadedMock.mockResolvedValue(undefined);
    ensureFinanceDataLoadedMock.mockReset();
    ensureFinanceDataLoadedMock.mockResolvedValue(undefined);
    ensureReferenceDataMock.mockReset();
    ensureReferenceDataMock.mockResolvedValue(undefined);
    ensureClientLoadedMock.mockReset();
    ensureClientLoadedMock.mockResolvedValue(null);
    fetchDealMock.mockImplementation(async (dealId: string) => ({
      id: dealId,
      title: `Сделка ${dealId}`,
      clientId: 'client-1',
      status: 'won' as const,
      createdAt: '2026-01-01T00:00:00Z',
      quotes: [],
      documents: [],
      clientName: 'Клиент 1',
    }));
    fetchTasksByDealMock.mockResolvedValue([]);
    fetchQuotesByDealMock.mockResolvedValue([]);
    createDealMock.mockImplementation(async () => ({
      id: 'deal-created',
      title: 'Новая сделка',
      clientId: 'client-1',
      status: 'open' as const,
      createdAt: '2026-01-01T00:00:00Z',
      quotes: [],
      documents: [],
      clientName: 'Клиент 1',
    }));
    updateDealMock.mockReset();
    updateDealMock.mockResolvedValue({
      id: 'deal-1',
      title: 'Сделка первая',
      clientId: 'client-1',
      status: 'open',
      createdAt: '2025-01-01T00:00:00Z',
      quotes: [],
      documents: [],
    });
  });

  it('does not load full finance data globally on deals route after authentication', async () => {
    renderAppContent('/deals');

    await waitFor(() => {
      expect(ensureFinanceDataLoadedMock).not.toHaveBeenCalled();
    });
  });

  it('loads lightweight commissions snapshot on commissions route', async () => {
    renderAppContent('/commissions');

    await waitFor(() => {
      expect(ensureCommissionsDataLoadedMock).toHaveBeenCalledTimes(1);
    });
    expect(ensureFinanceDataLoadedMock).not.toHaveBeenCalled();
  });

  it('keeps deals route neutral without explicit selectedDealId', async () => {
    appDataMock.deals = [
      {
        id: 'deal-1',
        title: 'Сделка первая',
        clientId: 'client-1',
        status: 'open',
        createdAt: '2025-01-01T00:00:00Z',
        quotes: [],
        documents: [],
        clientName: 'Клиент 1',
      },
    ];

    renderAppContent('/deals');

    await waitFor(() => {
      expect(screen.getByTestId('selected-deal')).toHaveTextContent('null');
    });
    expect(fetchQuotesByDeal).not.toHaveBeenCalled();
    expect(fetchTasksByDeal).not.toHaveBeenCalled();
  });

  it('does not render the removed hotkeys context top slot', async () => {
    appDataMock.deals = [
      {
        id: 'deal-1',
        title: 'Сделка первая',
        clientId: 'client-1',
        status: 'open',
        createdAt: '2025-01-01T00:00:00Z',
        quotes: [],
        documents: [],
        clientName: 'Клиент 1',
      },
    ];

    renderAppContent('/deals?dealId=deal-1');

    await waitFor(() => {
      expect(screen.getByTestId('selected-deal')).toHaveTextContent('deal-1');
    });

    expect(screen.queryByTestId('top-slot')).not.toBeInTheDocument();
  });

  it('loads quotes for a deal after manual selection from neutral deals route', async () => {
    appDataMock.deals = [
      {
        id: 'deal-1',
        title: 'Сделка первая',
        clientId: 'client-1',
        status: 'open',
        createdAt: '2025-01-01T00:00:00Z',
        quotes: [],
        documents: [],
        clientName: 'Клиент 1',
      },
      {
        id: 'deal-2',
        title: 'Сделка вторая',
        clientId: 'client-2',
        status: 'open',
        createdAt: '2025-02-01T00:00:00Z',
        quotes: [],
        documents: [],
        clientName: 'Клиент 2',
      },
    ];

    renderAppContent('/deals');

    await waitFor(() => {
      expect(screen.getByTestId('selected-deal')).toHaveTextContent('null');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Select deal-2' }));

    await waitFor(() => {
      expect(screen.getByTestId('selected-deal')).toHaveTextContent('deal-2');
      expect(fetchQuotesByDeal).toHaveBeenCalledWith('deal-2', { showDeleted: true });
      expect(fetchTasksByDeal).toHaveBeenCalledWith('deal-2', { showDeleted: true });
    });
  });

  it('restores cached quotes after deals refresh with embed-none payload', async () => {
    const cachedQuote = {
      id: 'quote-1',
      dealId: 'deal-1',
      sellerId: 'user-1',
      sellerName: 'Tester',
      insuranceCompanyId: 'ins-1',
      insuranceCompany: 'Компания',
      insuranceTypeId: 'type-1',
      insuranceType: 'Каско',
      sumInsured: 1000000,
      premium: 50000,
      deductible: null,
      officialDealer: false,
      gap: false,
      comments: 'Тест',
      createdAt: '2026-01-01T00:00:00Z',
      deletedAt: null,
    };

    appDataMock.deals = [
      {
        id: 'deal-1',
        title: 'Сделка первая',
        clientId: 'client-1',
        status: 'open',
        createdAt: '2025-01-01T00:00:00Z',
        quotes: [],
        documents: [],
        clientName: 'Клиент 1',
      },
    ];
    fetchQuotesByDealMock.mockResolvedValue([cachedQuote]);

    renderAppContent('/deals?dealId=deal-1');

    await waitFor(() => {
      expect(fetchQuotesByDeal).toHaveBeenCalledWith('deal-1', { showDeleted: true });
      expect(screen.getByTestId('selected-deal-quotes')).toHaveTextContent('quote-1');
    });

    refreshDealsMock.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Trigger search change' }));
    fireEvent.click(screen.getByRole('button', { name: 'Trigger search submit' }));

    await waitFor(() => {
      expect(refreshDealsMock).toHaveBeenCalledWith({ search: 'refresh' }, undefined);
      expect(screen.getByTestId('deals-list')).toHaveTextContent('deal-1');
      expect(screen.getByTestId('selected-deal-quotes')).toHaveTextContent('quote-1');
    });
  });

  it('invalidates cached deal tasks after task mutation and reloads data', async () => {
    appDataMock.deals = [
      {
        id: 'deal-1',
        title: 'Сделка первая',
        clientId: 'client-1',
        status: 'open',
        createdAt: '2025-01-01T00:00:00Z',
        quotes: [],
        documents: [],
        clientName: 'Клиент 1',
      },
      {
        id: 'deal-2',
        title: 'Сделка вторая',
        clientId: 'client-2',
        status: 'open',
        createdAt: '2025-02-01T00:00:00Z',
        quotes: [],
        documents: [],
        clientName: 'Клиент 2',
      },
    ];

    renderAppContent('/deals?dealId=deal-1');

    await waitFor(() => {
      expect(fetchTasksByDeal).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Trigger task update' }));

    await waitFor(() => {
      expect(updateTask).toHaveBeenCalledWith('task-1', { status: 'done' });
    });

    fireEvent.click(screen.getByRole('button', { name: 'Select deal-2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Select deal-1' }));

    await waitFor(() => {
      expect(fetchTasksByDeal).toHaveBeenCalledTimes(3);
    });
  });

  it('keeps deep-link selection when deal is loaded outside current deals list', async () => {
    appDataMock.deals = [];
    refreshDealsMock.mockResolvedValue([]);
    fetchDealMock.mockResolvedValue({
      id: 'deal-remote',
      title: 'Сделка удаленная',
      clientId: 'client-1',
      status: 'lost',
      createdAt: '2026-01-01T00:00:00Z',
      quotes: [],
      documents: [],
      clientName: 'Клиент 1',
    });

    renderAppContent('/deals?dealId=deal-remote');

    await waitFor(() => {
      expect(fetchDealMock).toHaveBeenCalledWith('deal-remote');
      expect(screen.getByTestId('selected-deal')).toHaveTextContent('deal-remote');
      expect(screen.getByTestId('selected-deal-title')).toHaveTextContent('Сделка удаленная');
    });
    expect(screen.getByTestId('deals-list')).toBeEmptyDOMElement();
  });

  it('hydrates the selected deal client when it is outside the reference page', async () => {
    appDataMock.deals = [
      {
        id: 'deal-1',
        title: 'Сделка 1',
        clientId: 'client-outside-page',
        status: 'open',
        createdAt: '2026-01-01T00:00:00Z',
        quotes: [],
        documents: [],
      },
    ];

    renderAppContent('/deals?dealId=deal-1');

    await waitFor(() => {
      expect(ensureClientLoadedMock).toHaveBeenCalledTimes(1);
      expect(ensureClientLoadedMock).toHaveBeenCalledWith('client-outside-page');
    });
  });

  it('keeps deep-linked deal object after deals list refresh drops it', async () => {
    appDataMock.deals = [
      {
        id: 'deal-remote',
        title: 'Сделка удаленная',
        clientId: 'client-1',
        status: 'lost',
        createdAt: '2026-01-01T00:00:00Z',
        quotes: [],
        documents: [],
        clientName: 'Клиент 1',
      },
    ];

    renderAppContent('/deals?dealId=deal-remote');

    await waitFor(() => {
      expect(screen.getByTestId('selected-deal-title')).toHaveTextContent('Сделка удаленная');
      expect(screen.getByTestId('deals-list')).toHaveTextContent('deal-remote');
    });

    refreshDealsMock.mockResolvedValue([]);
    fireEvent.click(screen.getByRole('button', { name: 'Trigger deals refresh' }));

    await waitFor(() => {
      expect(screen.getByTestId('selected-deal')).toHaveTextContent('deal-remote');
      expect(screen.getByTestId('selected-deal-title')).toHaveTextContent('Сделка удаленная');
      expect(screen.getByTestId('deals-list')).toBeEmptyDOMElement();
    });
  });

  it('opens deep-linked deal after authentication on the same URL', async () => {
    authStateMock.isAuthenticated = false;
    appDataMock.deals = [];
    fetchDealMock.mockResolvedValue({
      id: 'deal-auth',
      title: 'Сделка после входа',
      clientId: 'client-1',
      status: 'won',
      createdAt: '2026-01-01T00:00:00Z',
      quotes: [],
      documents: [],
      clientName: 'Клиент 1',
    });

    const view = renderAppContent('/deals?dealId=deal-auth');

    expect(fetchDealMock).not.toHaveBeenCalled();

    authStateMock.isAuthenticated = true;
    view.rerender(
      <MemoryRouter initialEntries={['/deals?dealId=deal-auth']}>
        <AppContent />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(fetchDealMock).toHaveBeenCalledWith('deal-auth');
      expect(screen.getByTestId('selected-deal')).toHaveTextContent('deal-auth');
    });
  });

  it('restores deep-linked deal after forced login redirect with next param', async () => {
    authStateMock.isAuthenticated = false;
    appDataMock.deals = [];
    fetchDealMock.mockResolvedValue({
      id: 'deal-after-login',
      title: 'Сделка после forced-login',
      clientId: 'client-1',
      status: 'open',
      createdAt: '2026-01-01T00:00:00Z',
      quotes: [],
      documents: [],
      clientName: 'Клиент 1',
    });

    const view = renderAppContent('/login?next=%2Fdeals%3FdealId%3Ddeal-after-login');

    expect(fetchDealMock).not.toHaveBeenCalled();

    authStateMock.isAuthenticated = true;
    view.rerender(
      <MemoryRouter initialEntries={['/login?next=%2Fdeals%3FdealId%3Ddeal-after-login']}>
        <AppContent />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(fetchDealMock).toHaveBeenCalledWith('deal-after-login');
      expect(screen.getByTestId('selected-deal')).toHaveTextContent('deal-after-login');
    });
    expect(window.sessionStorage.getItem('crm_post_login_redirect')).toBeNull();
  });

  it('keeps selected created deal when refresh payload does not contain it', async () => {
    appDataMock.deals = [
      {
        id: 'deal-1',
        title: 'Сделка первая',
        clientId: 'client-1',
        status: 'open',
        createdAt: '2025-01-01T00:00:00Z',
        quotes: [],
        documents: [],
        clientName: 'Клиент 1',
      },
    ];
    refreshDealsMock.mockResolvedValue(appDataMock.deals);

    renderAppContent('/deals?dealId=deal-1');
    await waitFor(() => {
      expect(screen.getByTestId('selected-deal')).toHaveTextContent('deal-1');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Trigger create deal' }));

    await waitFor(() => {
      expect(createDeal).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('selected-deal')).toHaveTextContent('deal-created');
      expect(screen.getByTestId('selected-deal-title')).toHaveTextContent('Новая сделка');
    });
    expect(screen.getByTestId('deals-list')).toHaveTextContent(/^deal-1$/);
    await waitFor(() => expect(refreshDealsMock).toHaveBeenCalledTimes(2));
    refreshDealsMock.mockClear();

    fireEvent.click(screen.getByRole('button', { name: 'Trigger search change' }));

    await waitFor(() => {
      expect(refreshDealsMock).not.toHaveBeenCalled();
      expect(screen.getByTestId('selected-deal')).toHaveTextContent('deal-created');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Trigger search submit' }));

    await waitFor(() => {
      expect(refreshDealsMock).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('selected-deal')).toHaveTextContent('deal-created');
      expect(screen.getByTestId('deals-list')).toHaveTextContent(/^deal-1$/);
    });
  });

  it('does not refresh deals on search input change without submit', async () => {
    appDataMock.deals = [
      {
        id: 'deal-1',
        title: 'Сделка первая',
        clientId: 'client-1',
        status: 'open',
        createdAt: '2025-01-01T00:00:00Z',
        quotes: [],
        documents: [],
        clientName: 'Клиент 1',
      },
    ];
    refreshDealsMock.mockResolvedValue(appDataMock.deals);

    renderAppContent('/deals?dealId=deal-1');
    await waitFor(() => {
      expect(screen.getByTestId('selected-deal')).toHaveTextContent('deal-1');
    });

    expect(refreshDealsMock).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Trigger search change' }));

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 350));
    });
    expect(refreshDealsMock).toHaveBeenCalledTimes(1);
  });

  it('refreshes deals on search clear action', async () => {
    appDataMock.deals = [
      {
        id: 'deal-1',
        title: 'Сделка первая',
        clientId: 'client-1',
        status: 'open',
        createdAt: '2025-01-01T00:00:00Z',
        quotes: [],
        documents: [],
        clientName: 'Клиент 1',
      },
    ];
    refreshDealsMock.mockResolvedValue(appDataMock.deals);

    renderAppContent('/deals?dealId=deal-1');

    await waitFor(() => {
      expect(screen.getByTestId('selected-deal')).toHaveTextContent('deal-1');
    });

    expect(refreshDealsMock).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Trigger search change' }));
    fireEvent.click(screen.getByRole('button', { name: 'Trigger search submit' }));
    await waitFor(() => {
      expect(refreshDealsMock).toHaveBeenCalledTimes(2);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Trigger search clear' }));
    await waitFor(() => {
      expect(refreshDealsMock).toHaveBeenCalledTimes(3);
    });
  });

  it('forces deals list refresh without losing selected deal', async () => {
    appDataMock.deals = [
      {
        id: 'deal-1',
        title: 'Сделка первая',
        clientId: 'client-1',
        status: 'open',
        createdAt: '2025-01-01T00:00:00Z',
        quotes: [],
        documents: [],
        clientName: 'Клиент 1',
      },
    ];
    refreshDealsMock.mockResolvedValue(appDataMock.deals);

    renderAppContent('/deals?dealId=deal-1');

    await waitFor(() => {
      expect(screen.getByTestId('selected-deal')).toHaveTextContent('deal-1');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Trigger deals refresh' }));

    await waitFor(() => {
      expect(refreshDealsMock).toHaveBeenLastCalledWith({}, { force: true });
      expect(screen.getByTestId('selected-deal')).toHaveTextContent('deal-1');
    });
  });

  it('shows a dedicated 403 error and clears the inaccessible selection', async () => {
    appDataMock.deals = [];
    fetchDealMock.mockRejectedValue(new APIError('Forbidden', 403, '/deals/deal-no-access/'));

    renderAppContent('/deals?dealId=deal-no-access');

    await waitFor(() => {
      expect(setErrorMock).toHaveBeenCalledWith('Нет доступа к выбранной сделке.');
      expect(screen.getByTestId('selected-deal')).toHaveTextContent('null');
    });
  });

  it('shows a dedicated 404 error and clears the missing selection', async () => {
    appDataMock.deals = [];
    fetchDealMock.mockRejectedValue(new APIError('Not found', 404, '/deals/deal-missing/'));

    renderAppContent('/deals?dealId=deal-missing');

    await waitFor(() => {
      expect(setErrorMock).toHaveBeenCalledWith('Выбранная сделка не найдена.');
      expect(screen.getByTestId('selected-deal')).toHaveTextContent('null');
    });
  });

  it('always clears deal focus after successful postpone', async () => {
    appDataMock.deals = [
      {
        id: 'deal-1',
        title: 'Сделка первая',
        clientId: 'client-1',
        status: 'open',
        createdAt: '2025-01-01T00:00:00Z',
        quotes: [],
        documents: [],
        clientName: 'Клиент 1',
      },
    ];
    refreshDealsMock.mockResolvedValue(appDataMock.deals);

    renderAppContent('/deals?dealId=deal-1');

    expect(screen.getByTestId('selected-deal')).toHaveTextContent('deal-1');
    expect(screen.getByTestId('focus-cleared')).toHaveTextContent('false');

    fireEvent.click(screen.getByRole('button', { name: 'Trigger postpone' }));

    await waitFor(() => {
      expect(updateDealMock).toHaveBeenCalled();
      expect(screen.getByTestId('selected-deal')).toHaveTextContent('null');
      expect(screen.getByTestId('focus-cleared')).toHaveTextContent('true');
    });
  });

  it('restores previous selection when postpone fails', async () => {
    appDataMock.deals = [
      {
        id: 'deal-1',
        title: 'Сделка первая',
        clientId: 'client-1',
        status: 'open',
        createdAt: '2025-01-01T00:00:00Z',
        quotes: [],
        documents: [],
        clientName: 'Клиент 1',
      },
    ];
    updateDealMock.mockRejectedValueOnce(new Error('network'));

    renderAppContent('/deals?dealId=deal-1');
    fireEvent.click(screen.getByRole('button', { name: 'Trigger postpone' }));

    await waitFor(() => {
      expect(updateDealMock).toHaveBeenCalled();
      expect(screen.getByTestId('selected-deal')).toHaveTextContent('deal-1');
      expect(screen.getByTestId('focus-cleared')).toHaveTextContent('false');
    });
  });
});
