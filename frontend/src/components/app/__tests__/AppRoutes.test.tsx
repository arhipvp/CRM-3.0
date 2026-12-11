import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import { AppRoutes } from '../AppRoutes';
import type { AppRoutesProps } from '../appRoutes.types';
import { loadDealsView } from '../routeLoaders';
import type { DealMailboxCreateResult, DealMailboxSyncResult } from '../../../api/deals';
import { NotificationProvider } from '../../../contexts/NotificationProvider';
import type { ChatMessage, Deal, Statement } from '../../../types';

vi.mock('../../../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../api')>()),
  fetchDealNotes: async () => [],
  fetchDealDriveFiles: async () => ({ files: [] }),
}));

vi.mock('../../views/CommissionsView', () => ({
  CommissionsView: ({ isLoading }: { isLoading?: boolean }) => (
    <div>
      <div>CommissionsView mock</div>
      <div>{isLoading ? 'blocking-loader' : 'content-visible'}</div>
    </div>
  ),
}));

const noop = vi.fn();
const noopAsync = vi.fn(async () => undefined);

const createDealStub = (): Deal => ({
  id: 'deal-1',
  title: 'Deal',
  clientId: 'client-1',
  status: 'open',
  createdAt: '2026-03-06T10:00:00Z',
  quotes: [],
  documents: [],
});

const createStatementStub = (): Statement => ({
  id: 'statement-1',
  name: 'Statement',
  statementType: 'income',
  status: 'draft',
  createdAt: '2026-03-06T10:00:00Z',
  updatedAt: '2026-03-06T10:00:00Z',
});

const createMailboxCreateResultStub = (): DealMailboxCreateResult => ({
  deal: createDealStub(),
  mailboxInitialPassword: null,
});

const createMailboxSyncResultStub = (): DealMailboxSyncResult => ({
  deal: createDealStub(),
  mailboxSync: {
    processed: 0,
    skipped: 0,
    failed: 0,
    deleted: 0,
  },
});

const createChatMessageStub = (): ChatMessage => ({
  id: 'chat-1',
  deal: 'deal-1',
  author_name: 'Test User',
  author_display_name: 'Test User',
  body: 'test',
  created_at: '2026-03-06T10:00:00Z',
});

const createProps = (): AppRoutesProps => ({
  data: {
    deals: [],
    dealsList: [],
    clients: [],
    policies: [],
    policiesList: [],
    payments: [],
    financialRecords: [],
    statements: [],
    salesChannels: [],
    tasks: [],
    users: [],
    currentUser: null,
    clientDuplicateHints: {},
  },
  dealsActions: {
    onClientEdit: noop,
    onClientOpenById: noopAsync,
    onClientDelete: noop,
    onClientMerge: noop,
    onClientFindSimilar: noop,
    onClientNormalizeName: noopAsync,
    selectedDealId: null,
    onSelectDeal: noop,
    onCloseDeal: vi.fn(async () => undefined),
    onReopenDeal: vi.fn(async () => undefined),
    onUpdateDeal: vi.fn(async () => undefined),
    onPinDeal: vi.fn(async () => undefined),
    onUnpinDeal: vi.fn(async () => undefined),
    onRequestAddQuote: noop,
    onRequestEditQuote: noop,
    onRequestAddPolicy: noop,
    onRequestEditPolicy: noop,
    onRequestAddClient: noop,
    pendingDealClient: null,
    onPendingDealClientConsumed: noop,
    onDeleteQuote: vi.fn(async () => undefined),
    onDeletePolicy: vi.fn(async () => undefined),
    onDriveFolderCreated: noop,
    onCreateDealMailbox: vi.fn(async () => createMailboxCreateResultStub()),
    onCheckDealMailbox: vi.fn(async () => createMailboxSyncResultStub()),
    onFetchChatMessages: vi.fn(async () => []),
    onSendChatMessage: vi.fn(async () => createChatMessageStub()),
    onDeleteChatMessage: vi.fn(async () => undefined),
    onFetchDealHistory: vi.fn(async () => []),
    onFetchDealEvents: vi.fn(async () => []),
    onCreateDealEvent: vi.fn(async () => ({
      id: 'event-1',
      deal: 'deal-1',
      eventType: 'manual' as const,
      eventTypeDisplay: 'Ручное событие',
      eventDate: '2027-06-16',
      title: 'Причина',
      description: '',
      sourceType: '',
      sourceId: '',
      metadata: {},
      createdAt: '2026-06-16T10:00:00Z',
    })),
    onUpdateDealEvent: vi.fn(async () => ({
      id: 'event-1',
      deal: 'deal-1',
      eventType: 'manual' as const,
      eventTypeDisplay: 'Ручное событие',
      eventDate: '2027-06-17',
      title: 'Обновленная причина',
      description: '',
      sourceType: '',
      sourceId: '',
      metadata: {},
      createdAt: '2026-06-16T10:00:00Z',
    })),
    onDeleteDealEvent: vi.fn(async () => undefined),
    onCreateTask: vi.fn(async () => undefined),
    onUpdateTask: vi.fn(async () => undefined),
    onDeleteTask: vi.fn(async () => undefined),
    onDeleteDeal: vi.fn(async () => undefined),
    onRestoreDeal: vi.fn(async () => undefined),
    onMergeDeals: vi.fn(async () => undefined),
  },
  financeActions: {
    onAddPayment: noopAsync,
    onUpdatePayment: noopAsync,
    onDeletePayment: noopAsync,
    onAddFinancialRecord: noopAsync,
    onUpdateFinancialRecord: noopAsync,
    onDeleteFinancialRecord: noopAsync,
    onCreateFinanceStatement: vi.fn(async () => createStatementStub()),
    onDeleteFinanceStatement: noopAsync,
    onRemoveFinanceStatementRecords: noopAsync,
    onApplyFinanceStatementAmount: vi.fn(async () => ({
      updated: 0,
      unchanged: 0,
      skipped: 0,
      skippedReasons: {},
      records: [],
      statement: createStatementStub(),
    })),
    onUpdateFinanceStatement: vi.fn(async () => createStatementStub()),
  },
  filters: {
    dealSearch: '',
    onDealSearchChange: noop,
    onDealSearchSubmit: noop,
    dealExecutorFilter: '',
    onDealExecutorFilterChange: noop,
    dealShowDeleted: false,
    onDealShowDeletedChange: noop,
    dealShowClosed: false,
    onDealShowClosedChange: noop,
    onDealOrderingChange: noop,
    dealClientFilter: null,
    onDealClientFilterChange: noop,
    dealsQueryKey: 'deals-default',
  },
  loading: {
    onLoadMoreDeals: vi.fn(async () => undefined),
    dealsHasMore: false,
    dealsTotalCount: 0,
    isLoadingMoreDeals: false,
    isDealsListLoading: false,
    dealsListError: null,
    onLoadMorePolicies: vi.fn(async () => undefined),
    policiesHasMore: false,
    isLoadingMorePolicies: false,
    isPoliciesListLoading: false,
    isCommissionsDataLoading: false,
    hasCommissionsSnapshotLoaded: false,
    isFinanceDataLoading: false,
    hasFinanceSnapshotLoaded: false,
    isTasksLoading: false,
  },
});

describe('AppRoutes /deals', () => {
  it('renders the selected detail outside the filtered list without including it as a row', async () => {
    await loadDealsView();
    const props = createProps();
    const visibleDeal = { ...createDealStub(), title: 'Сделка по фильтру' };
    const selectedDeal = { ...createDealStub(), id: 'outside-list', title: 'Карточка по ссылке' };
    props.data.deals = [visibleDeal, selectedDeal];
    props.data.dealsList = [visibleDeal];
    props.dealsActions.selectedDealId = selectedDeal.id;
    props.loading.dealsTotalCount = 1;

    render(
      <MemoryRouter initialEntries={[`/deals?dealId=${selectedDeal.id}`]}>
        <NotificationProvider>
          <AppRoutes {...props} />
        </NotificationProvider>
      </MemoryRouter>,
    );

    expect(await screen.findByRole('heading', { name: selectedDeal.title })).toBeInTheDocument();
    const list = within(screen.getByTestId('deals-list-scroll'));
    expect(list.getByText(visibleDeal.title)).toBeInTheDocument();
    expect(list.queryByText(selectedDeal.title)).not.toBeInTheDocument();
    expect(screen.getByText('Загружено 1 из 1')).toBeInTheDocument();
  });
});

describe('AppRoutes /commissions', () => {
  it('shows blocking loader on initial finance load without existing data', async () => {
    const props = createProps();
    props.loading.isCommissionsDataLoading = true;
    props.loading.hasCommissionsSnapshotLoaded = false;

    render(
      <MemoryRouter initialEntries={['/commissions']}>
        <AppRoutes {...props} />
      </MemoryRouter>,
    );

    expect(await screen.findByText('blocking-loader')).toBeInTheDocument();
  });

  it('keeps commissions content visible when data already exists', async () => {
    const props = createProps();
    props.data.financialRecords = [
      {
        id: 'record-1',
        paymentId: 'payment-1',
        amount: '1000',
        createdAt: '2026-03-06T10:00:00Z',
        updatedAt: '2026-03-06T10:00:00Z',
      },
    ];
    props.loading.isCommissionsDataLoading = true;
    props.loading.hasCommissionsSnapshotLoaded = true;

    render(
      <MemoryRouter initialEntries={['/commissions']}>
        <AppRoutes {...props} />
      </MemoryRouter>,
    );

    expect(await screen.findByText('content-visible')).toBeInTheDocument();
  });
});
