import type { AttachFinanceStatementRecordsResult, FilterParams } from '../../api';
import type { DealMailboxCreateResult, DealMailboxSyncResult } from '../../api/deals';
import type { AddFinancialRecordFormValues } from '../../components/forms/AddFinancialRecordForm';
import type { AddPaymentFormValues } from '../../components/forms/AddPaymentForm';
import type { DealFormValues, PreselectedDealClient } from '../../components/forms/DealForm';
import type { DealClientFilter } from '../views/dealsView/dealsListTypes';
import type { AddTaskFormValues } from '../forms/AddTaskForm';
import type {
  ActivityLog,
  ChatMessage,
  Client,
  ClientDuplicateHint,
  Deal,
  DealTimelineEvent,
  FinancialRecord,
  Payment,
  PoliciesKPI,
  Policy,
  Quote,
  SalesChannel,
  Statement,
  StatementAmountApplyMode,
  StatementAmountApplyResult,
  Task,
  User,
} from '../../types';

export type DealFocusRequest = { dealId: string; nonce: number };

export interface AppRouteDataBundle {
  deals: Deal[];
  dealsList: Deal[];
  clients: Client[];
  clientDuplicateHints: Record<string, ClientDuplicateHint>;
  policies: Policy[];
  policiesList: Policy[];
  payments: Payment[];
  financialRecords: FinancialRecord[];
  statements: Statement[];
  salesChannels: SalesChannel[];
  tasks: Task[];
  users: User[];
  currentUser: User | null;
}

export interface AppRouteDealsActions {
  onClientEdit: (client: Client) => void;
  onClientOpenById: (clientId: string) => Promise<void>;
  onClientDelete: (client: Client) => void;
  onClientMerge: (client: Client) => void;
  onClientFindSimilar: (client: Client) => void;
  onClientNormalizeName: (client: Client, normalizedName: string) => Promise<void>;
  onShowClientDeals?: (clientId: string) => void;
  selectedDealId: string | null;
  isDealFocusCleared?: boolean;
  dealRowFocusRequest?: DealFocusRequest | null;
  dealAccessMessage?: string | null;
  onClearDealAccessMessage?: () => void;
  onSelectDeal: (dealId: string) => void;
  onClearDealFocus?: () => void;
  onDealPreview?: (dealId: string) => void;
  onCloseDeal: (
    dealId: string,
    payload: { reason: string; status?: 'won' | 'lost' },
  ) => Promise<void>;
  onReopenDeal: (dealId: string) => Promise<void>;
  onUpdateDeal: (dealId: string, data: DealFormValues) => Promise<void>;
  onRefreshDeal?: (dealId: string) => Promise<void>;
  onRefreshDealsList?: () => Promise<void>;
  onRetryDealsList?: () => Promise<void>;
  onPinDeal: (dealId: string) => Promise<void>;
  onUnpinDeal: (dealId: string) => Promise<void>;
  onPostponeDeal?: (dealId: string, data: DealFormValues) => Promise<void>;
  onRequestAddQuote: (dealId: string) => void;
  onRequestEditQuote: (quote: Quote) => void;
  onRequestAddPolicy: (dealId: string) => void;
  onRequestEditPolicy: (policy: Policy) => void;
  onRequestAddClient: () => void;
  pendingDealClient: PreselectedDealClient | null;
  onPendingDealClientConsumed: () => void;
  onDeleteQuote: (dealId: string, quoteId: string) => Promise<void>;
  onDeletePolicy: (policyId: string) => Promise<void>;
  onMovePolicy?: (policyId: string, targetDealId: string) => Promise<void>;
  onUpdatePolicyRenewed?: (policyId: string, isRenewed: boolean) => Promise<void>;
  onDriveFolderCreated: (dealId: string, folderId: string) => void;
  onCreateDealMailbox: (dealId: string) => Promise<DealMailboxCreateResult>;
  onCheckDealMailbox: (dealId: string) => Promise<DealMailboxSyncResult>;
  onFetchChatMessages: (dealId: string, options?: RequestInit) => Promise<ChatMessage[]>;
  onSendChatMessage: (dealId: string, body: string) => Promise<ChatMessage>;
  onDeleteChatMessage: (messageId: string) => Promise<void>;
  onFetchDealHistory: (
    dealId: string,
    includeDeleted?: boolean,
    options?: RequestInit,
  ) => Promise<ActivityLog[]>;
  onFetchDealEvents: (
    dealId: string,
    includeDeleted?: boolean,
    options?: RequestInit,
  ) => Promise<DealTimelineEvent[]>;
  dealEventsRefreshTokens?: Record<string, number>;
  onCreateDealEvent: (
    dealId: string,
    data: { eventDate: string; reason: string },
  ) => Promise<DealTimelineEvent>;
  onUpdateDealEvent: (
    dealId: string,
    eventId: string,
    data: { eventDate?: string; reason?: string },
  ) => Promise<DealTimelineEvent>;
  onDeleteDealEvent: (dealId: string, eventId: string) => Promise<void>;
  onCreateTask: (dealId: string, data: AddTaskFormValues) => Promise<void>;
  onUpdateTask: (taskId: string, data: Partial<AddTaskFormValues>) => Promise<void>;
  onRefreshPolicies?: (options?: { force?: boolean }) => Promise<void>;
  onDeleteTask: (taskId: string) => Promise<void>;
  onRefreshPoliciesList?: (filters?: FilterParams) => Promise<PoliciesKPI | undefined>;
  onDeleteDeal: (dealId: string) => Promise<void>;
  onRestoreDeal: (dealId: string) => Promise<void>;
  onMergeDeals: (
    targetDealId: string,
    sourceDealIds: string[],
    finalDeal: DealFormValues,
    previewSnapshotId?: string | undefined,
  ) => Promise<void>;
  onPolicyDraftReady?: (
    dealId: string,
    parsed: Record<string, unknown>,
    fileName?: string | null,
    fileId?: string | null,
  ) => void;
}

export interface AppRouteFinanceActions {
  onAddPayment: (values: AddPaymentFormValues) => Promise<void>;
  onUpdatePayment: (paymentId: string, values: AddPaymentFormValues) => Promise<void>;
  onDeletePayment: (paymentId: string) => Promise<void>;
  onMarkPaymentPaid?: (paymentId: string, actualDate: string) => Promise<void>;
  onAddFinancialRecord: (values: AddFinancialRecordFormValues) => Promise<void>;
  onMarkFinancialRecordPaid?: (recordId: string, paidDate: string) => Promise<void>;
  onUpdateFinancialRecord: (
    recordId: string,
    values: AddFinancialRecordFormValues,
  ) => Promise<void>;
  onDeleteFinancialRecord: (recordId: string) => Promise<void>;
  onCreateFinanceStatement: (values: {
    name: string;
    statementType: Statement['statementType'];
    counterparty?: string;
    comment?: string;
    recordIds?: string[];
  }) => Promise<Statement>;
  onDeleteFinanceStatement: (statementId: string) => Promise<void>;
  onAttachFinanceStatementRecords?: (
    statementId: string,
    recordIds: string[],
  ) => Promise<AttachFinanceStatementRecordsResult>;
  onRemoveFinanceStatementRecords: (statementId: string, recordIds: string[]) => Promise<void>;
  onApplyFinanceStatementAmount: (
    statementId: string,
    values: { mode: StatementAmountApplyMode; value: string },
  ) => Promise<StatementAmountApplyResult>;
  onUpdateFinanceStatement: (
    statementId: string,
    values: Partial<{
      name: string;
      statementType: Statement['statementType'];
      status: Statement['status'];
      counterparty: string;
      comment: string;
      paidAt: string | null;
      recordIds: string[];
    }>,
  ) => Promise<Statement>;
}

export interface AppRouteFilterState {
  dealSearch: string;
  onDealSearchChange: (value: string) => void;
  onDealSearchSubmit: (value?: string) => void;
  dealExecutorFilter: string;
  onDealExecutorFilterChange: (value: string) => void;
  dealShowDeleted: boolean;
  onDealShowDeletedChange: (value: boolean) => void;
  dealShowClosed: boolean;
  onDealShowClosedChange: (value: boolean) => void;
  dealOrdering?: string;
  onDealOrderingChange: (value: string | undefined) => void;
  dealClientFilter: DealClientFilter | null;
  onDealClientFilterChange: (client: DealClientFilter | null) => void;
  dealsQueryKey: string;
}

export interface AppRouteLoadingState {
  onRefreshTasks?: (options?: {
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
  }) => Promise<void>;
  tasksPage?: number;
  tasksTotalCount?: number;
  onRefreshCommissionsSnapshot?: (options?: {
    showDeleted?: boolean;
    refreshFinance?: boolean;
  }) => Promise<void>;
  onLoadMoreStatements?: () => Promise<void>;
  statementsTotalCount?: number;
  statementsHasMore?: boolean;
  isLoadingMoreStatements?: boolean;
  onLoadMoreDeals: () => Promise<void>;
  dealsHasMore: boolean;
  dealsTotalCount: number;
  isLoadingMoreDeals: boolean;
  isRefreshingDealsList?: boolean;
  isDealsListLoading: boolean;
  dealsListError: string | null;
  onLoadMorePolicies: () => Promise<void>;
  policiesHasMore: boolean;
  isLoadingMorePolicies: boolean;
  isPoliciesListLoading: boolean;
  policiesListError?: string | null;
  isCommissionsDataLoading: boolean;
  hasCommissionsSnapshotLoaded: boolean;
  isFinanceDataLoading: boolean;
  hasFinanceSnapshotLoaded: boolean;
  isTasksLoading: boolean;
  isSelectedDealTasksLoading?: boolean;
  isSelectedDealQuotesLoading?: boolean;
}

export interface AppRoutesProps {
  data: AppRouteDataBundle;
  dealsActions: AppRouteDealsActions;
  financeActions: AppRouteFinanceActions;
  filters: AppRouteFilterState;
  loading: AppRouteLoadingState;
}
