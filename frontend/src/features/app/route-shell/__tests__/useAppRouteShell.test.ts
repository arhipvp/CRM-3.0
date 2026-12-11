import type {
  AppRouteDealsActions,
  AppRouteFinanceActions,
} from '../../../../components/app/appRoutes.types';
import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import type { AppRouteShellResult } from '../types';
import { useAppRouteShell } from '../useAppRouteShell';

describe('useAppRouteShell', () => {
  it('returns the same binding contract shape for AppRoutes', () => {
    const noopDealsAction = {
      onCreateDealMailbox: (async () =>
        undefined) as unknown as AppRouteDealsActions['onCreateDealMailbox'],
      onCheckDealMailbox: (async () =>
        undefined) as unknown as AppRouteDealsActions['onCheckDealMailbox'],
      onSendChatMessage: (async () =>
        undefined) as unknown as AppRouteDealsActions['onSendChatMessage'],
    };
    const noopFinanceAction = {
      onCreateFinanceStatement: (async () =>
        undefined) as unknown as AppRouteFinanceActions['onCreateFinanceStatement'],
      onUpdateFinanceStatement: (async () =>
        undefined) as unknown as AppRouteFinanceActions['onUpdateFinanceStatement'],
      onApplyFinanceStatementAmount: (async () =>
        undefined) as unknown as AppRouteFinanceActions['onApplyFinanceStatementAmount'],
    };

    const bindings: AppRouteShellResult = {
      routeData: {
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
      routeDealsActions: {
        onClientEdit: () => undefined,
        onClientOpenById: async () => undefined,
        onClientDelete: () => undefined,
        onClientMerge: () => undefined,
        onClientFindSimilar: () => undefined,
        onClientNormalizeName: async () => undefined,
        selectedDealId: null,
        onSelectDeal: () => undefined,
        onCloseDeal: async () => undefined,
        onReopenDeal: async () => undefined,
        onUpdateDeal: async () => undefined,
        onPinDeal: async () => undefined,
        onUnpinDeal: async () => undefined,
        onRequestAddQuote: () => undefined,
        onRequestEditQuote: () => undefined,
        onRequestAddPolicy: () => undefined,
        onRequestEditPolicy: () => undefined,
        onRequestAddClient: () => undefined,
        pendingDealClient: null,
        onPendingDealClientConsumed: () => undefined,
        onDeleteQuote: async () => undefined,
        onDeletePolicy: async () => undefined,
        onDriveFolderCreated: () => undefined,
        onCreateDealMailbox: noopDealsAction.onCreateDealMailbox,
        onCheckDealMailbox: noopDealsAction.onCheckDealMailbox,
        onFetchChatMessages: async () => [],
        onSendChatMessage: noopDealsAction.onSendChatMessage,
        onDeleteChatMessage: async () => undefined,
        onFetchDealHistory: async () => [],
        onFetchDealEvents: async () => [],
        onCreateDealEvent: async () => ({
          id: 'event-1',
          deal: 'deal-1',
          eventType: 'manual',
          eventTypeDisplay: 'Ручное событие',
          eventDate: '2027-06-16',
          title: 'Причина',
          description: '',
          sourceType: '',
          sourceId: '',
          metadata: {},
          createdAt: '2026-06-16T10:00:00Z',
        }),
        onUpdateDealEvent: async () => ({
          id: 'event-1',
          deal: 'deal-1',
          eventType: 'manual',
          eventTypeDisplay: 'Ручное событие',
          eventDate: '2027-06-17',
          title: 'Обновленная причина',
          description: '',
          sourceType: '',
          sourceId: '',
          metadata: {},
          createdAt: '2026-06-16T10:00:00Z',
        }),
        onDeleteDealEvent: async () => undefined,
        onCreateTask: async () => undefined,
        onUpdateTask: async () => undefined,
        onDeleteTask: async () => undefined,
        onDeleteDeal: async () => undefined,
        onRestoreDeal: async () => undefined,
        onMergeDeals: async () => undefined,
      },
      routeFilters: {
        dealSearch: '',
        onDealSearchChange: () => undefined,
        onDealSearchSubmit: () => undefined,
        dealExecutorFilter: '',
        onDealExecutorFilterChange: () => undefined,
        dealShowDeleted: false,
        onDealShowDeletedChange: () => undefined,
        dealShowClosed: false,
        onDealShowClosedChange: () => undefined,
        dealOrdering: undefined,
        onDealOrderingChange: () => undefined,
        dealClientFilter: null,
        onDealClientFilterChange: () => undefined,
        dealsQueryKey: 'deals-default',
      },
      routeFinanceActions: {
        onAddPayment: async () => undefined,
        onUpdatePayment: async () => undefined,
        onDeletePayment: async () => undefined,
        onAddFinancialRecord: async () => undefined,
        onUpdateFinancialRecord: async () => undefined,
        onDeleteFinancialRecord: async () => undefined,
        onCreateFinanceStatement: noopFinanceAction.onCreateFinanceStatement,
        onDeleteFinanceStatement: async () => undefined,
        onRemoveFinanceStatementRecords: async () => undefined,
        onApplyFinanceStatementAmount: noopFinanceAction.onApplyFinanceStatementAmount,
        onUpdateFinanceStatement: noopFinanceAction.onUpdateFinanceStatement,
      },
      routeLoading: {
        onLoadMoreDeals: async () => undefined,
        dealsHasMore: false,
        dealsTotalCount: 0,
        isLoadingMoreDeals: false,
        isDealsListLoading: false,
        dealsListError: null,
        onLoadMorePolicies: async () => undefined,
        policiesHasMore: false,
        isLoadingMorePolicies: false,
        isPoliciesListLoading: false,
        isCommissionsDataLoading: false,
        hasCommissionsSnapshotLoaded: true,
        isFinanceDataLoading: false,
        hasFinanceSnapshotLoaded: true,
        isTasksLoading: false,
      },
    };

    const { result } = renderHook(() => useAppRouteShell(bindings));

    expect(result.current.routeData).toBe(bindings.routeData);
    expect(result.current.routeDealsActions).toBe(bindings.routeDealsActions);
    expect(result.current.routeFilters).toBe(bindings.routeFilters);
    expect(result.current.routeFinanceActions).toBe(bindings.routeFinanceActions);
    expect(result.current.routeLoading).toBe(bindings.routeLoading);
  });
});
