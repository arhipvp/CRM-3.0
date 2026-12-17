import React, { Suspense, lazy } from 'react';
import type { DealFormValues, PreselectedDealClient } from '../forms/DealForm';
import type { QuoteFormValues } from '../forms/AddQuoteForm';
import type { AddPaymentFormValues } from '../forms/AddPaymentForm';
import { AddFinancialRecordFormValues } from '../forms/AddFinancialRecordForm';
import type {
  Client,
  FinancialRecord,
  FinancialRecordModalState,
  Payment,
  PaymentModalState,
  Policy,
  PolicyRecognitionContext,
  Quote,
  SalesChannel,
  User,
} from '../../types';
import type { ModalType } from './types';
import type { PolicyFormValues } from '../forms/addPolicy/types';
import { PolicyRecognitionLayout } from '../forms/PolicyRecognitionLayout';
import { FormModal } from '../common/modal/FormModal';
import { buildPolicyFormValues } from './policyFormValues';

const APP_OVERLAY_MODAL_Z_INDEX = 70;

const ClientForm = lazy(async () => {
  const module = await import('../forms/ClientForm');
  return { default: module.ClientForm };
});
const DealForm = lazy(async () => {
  const module = await import('../forms/DealForm');
  return { default: module.DealForm };
});
const AddQuoteForm = lazy(async () => {
  const module = await import('../forms/AddQuoteForm');
  return { default: module.AddQuoteForm };
});
const AddPolicyForm = lazy(async () => {
  const module = await import('../forms/AddPolicyForm');
  return { default: module.AddPolicyForm };
});
const PaymentModal = lazy(async () => {
  const module = await import('../payments/PaymentModal');
  return { default: module.PaymentModal };
});
const FinancialRecordModal = lazy(async () => {
  const module = await import('../financialRecords/FinancialRecordModal');
  return { default: module.FinancialRecordModal };
});
const ModalLoadingFallback = () => <div className="py-8 text-sm text-slate-500">Загрузка...</div>;

interface PolicyPrefill {
  recognition?: PolicyRecognitionContext;
  values?: PolicyFormValues;
  insuranceCompanyName?: string;
  insuranceTypeName?: string;
  mortgageBankName?: string;
}

interface AppModalsProps {
  modal: ModalType;
  setModal: React.Dispatch<React.SetStateAction<ModalType>>;
  clients: Client[];
  policies?: Policy[];
  users: User[];
  openClientModal: (afterModal?: ModalType | null) => void;
  closeClientModal: () => void;
  isClientModalOverlayOpen: boolean;
  handleAddClient: (data: {
    name: string;
    isCounterparty?: boolean;
    referredBy?: string | null;
    phone?: string;
    birthDate?: string | null;
    notes?: string | null;
    email?: string | null;
  }) => Promise<void>;
  handleAddDeal: (data: DealFormValues) => Promise<void>;
  pendingDealClient: PreselectedDealClient | null;
  onPendingDealClientConsumed: () => void;
  quoteDealId: string | null;
  setQuoteDealId: React.Dispatch<React.SetStateAction<string | null>>;
  handleAddQuote: (dealId: string, values: QuoteFormValues) => Promise<void>;
  editingQuote: Quote | null;
  handleUpdateQuote: (values: QuoteFormValues) => Promise<void>;
  policyDealId: string | null;
  policyDefaultCounterparty?: string;
  isPolicyClientLoading?: boolean;
  policyClientError?: string | null;
  retryPolicyClientLoad?: () => void;
  closePolicyModal: () => void;
  policyPrefill: PolicyPrefill | null;
  editingPolicy: Policy | null;
  setEditingPolicy: React.Dispatch<React.SetStateAction<Policy | null>>;
  salesChannels: SalesChannel[];
  handleAddPolicy: (dealId: string, values: PolicyFormValues) => Promise<void>;
  handleUpdatePolicy: (policyId: string, values: PolicyFormValues) => Promise<void>;
  policyDealExecutorName?: string | null;
  editingPolicyExecutorName?: string | null;
  paymentModal: PaymentModalState | null;
  setPaymentModal: React.Dispatch<React.SetStateAction<PaymentModalState | null>>;
  handleUpdatePayment: (paymentId: string, values: AddPaymentFormValues) => Promise<void>;
  payments: Payment[];
  financialRecordModal: FinancialRecordModalState | null;
  setFinancialRecordModal: React.Dispatch<React.SetStateAction<FinancialRecordModalState | null>>;
  handleUpdateFinancialRecord: (
    recordId: string,
    values: AddFinancialRecordFormValues,
  ) => Promise<void>;
  financialRecords: FinancialRecord[];
  setEditingQuote: React.Dispatch<React.SetStateAction<Quote | null>>;
  confirm: (options: {
    title?: string;
    message: string;
    confirmText?: string;
    cancelText?: string;
    tone?: 'danger' | 'primary';
  }) => Promise<boolean>;
}

export const AppModals: React.FC<AppModalsProps> = ({
  modal,
  setModal,
  clients,
  users,
  openClientModal,
  closeClientModal,
  isClientModalOverlayOpen,
  handleAddClient,
  handleAddDeal,
  pendingDealClient,
  onPendingDealClientConsumed,
  quoteDealId,
  setQuoteDealId,
  handleAddQuote,
  editingQuote,
  handleUpdateQuote,
  policyDealId,
  policyDefaultCounterparty,
  isPolicyClientLoading,
  policyClientError,
  retryPolicyClientLoad,
  closePolicyModal,
  policyPrefill,
  editingPolicy,
  setEditingPolicy,
  salesChannels,
  handleAddPolicy,
  handleUpdatePolicy,
  policyDealExecutorName,
  editingPolicyExecutorName,
  paymentModal,
  setPaymentModal,
  handleUpdatePayment,
  payments,
  financialRecordModal,
  setFinancialRecordModal,
  handleUpdateFinancialRecord,
  financialRecords,
  setEditingQuote,
  confirm,
}) => {
  const editingPolicyPayments = React.useMemo(
    () =>
      editingPolicy ? payments.filter((payment) => payment.policyId === editingPolicy.id) : [],
    [editingPolicy, payments],
  );
  const editingPolicyInitialValues = React.useMemo(
    () =>
      editingPolicy
        ? buildPolicyFormValues(editingPolicy, editingPolicyPayments, financialRecords)
        : undefined,
    [editingPolicy, editingPolicyPayments, financialRecords],
  );
  const [isAddPolicyDirty, setIsAddPolicyDirty] = React.useState(false);
  const [isEditPolicyDirty, setIsEditPolicyDirty] = React.useState(false);

  React.useEffect(() => {
    if (!policyDealId) {
      setIsAddPolicyDirty(false);
    }
  }, [policyDealId]);

  React.useEffect(() => {
    if (!editingPolicy) {
      setIsEditPolicyDirty(false);
    }
  }, [editingPolicy]);

  const requestClosePolicyModal = async () => {
    if (isAddPolicyDirty) {
      const confirmed = await confirm({
        title: 'Закрыть форму полиса?',
        message: 'В форме есть несохранённые изменения. Закрыть без сохранения?',
        confirmText: 'Закрыть',
        cancelText: 'Остаться',
        tone: 'danger',
      });
      if (!confirmed) {
        return;
      }
    }

    setIsAddPolicyDirty(false);
    closePolicyModal();
  };

  const requestCloseEditingPolicyModal = async () => {
    if (isEditPolicyDirty) {
      const confirmed = await confirm({
        title: 'Закрыть форму полиса?',
        message: 'В форме есть несохранённые изменения. Закрыть без сохранения?',
        confirmText: 'Закрыть',
        cancelText: 'Остаться',
        tone: 'danger',
      });
      if (!confirmed) {
        return;
      }
    }

    setIsEditPolicyDirty(false);
    setEditingPolicy(null);
  };

  return (
    <Suspense fallback={<ModalLoadingFallback />}>
      <>
        {modal === 'client' && (
          <FormModal isOpen title="Новый клиент" onClose={closeClientModal}>
            <ClientForm clients={clients} onSubmit={handleAddClient} />
          </FormModal>
        )}

        {modal === 'deal' && (
          <FormModal
            isOpen
            title="Новая сделка"
            onClose={() => setModal(null)}
            closeOnOverlayClick={false}
          >
            <DealForm
              clients={clients}
              users={users}
              onSubmit={handleAddDeal}
              preselectedClient={pendingDealClient}
              onPreselectedClientConsumed={onPendingDealClientConsumed}
              onRequestAddClient={() => openClientModal('deal')}
            />
          </FormModal>
        )}

        {quoteDealId && (
          <FormModal
            isOpen
            title="Добавить расчёт"
            onClose={() => setQuoteDealId(null)}
            zIndex={APP_OVERLAY_MODAL_Z_INDEX}
          >
            <AddQuoteForm
              onSubmit={(values) => handleAddQuote(quoteDealId, values)}
              onCancel={() => setQuoteDealId(null)}
            />
          </FormModal>
        )}

        {editingQuote && (
          <FormModal
            isOpen
            title="Редактировать расчёт"
            onClose={() => setEditingQuote(null)}
            zIndex={APP_OVERLAY_MODAL_Z_INDEX}
          >
            <AddQuoteForm
              initialValues={editingQuote}
              onSubmit={handleUpdateQuote}
              onCancel={() => setEditingQuote(null)}
            />
          </FormModal>
        )}

        {policyDealId && (
          <FormModal
            isOpen
            title="Добавить полис"
            onClose={() => {
              void requestClosePolicyModal();
            }}
            size="xl"
            zIndex={APP_OVERLAY_MODAL_Z_INDEX}
            closeOnOverlayClick={false}
            panelClassName={
              policyPrefill?.recognition
                ? 'h-[92dvh] max-w-[90rem]!'
                : 'flex max-h-[92vh] flex-col overflow-hidden'
            }
            bodyClassName="min-h-0 flex-1 overflow-hidden p-0"
            bodyScrollable={false}
          >
            <PolicyRecognitionLayout context={policyPrefill?.recognition}>
              {isPolicyClientLoading ? (
                <div className="p-6 text-sm text-slate-500" role="status">
                  Загрузка клиента сделки...
                </div>
              ) : policyClientError ? (
                <div className="space-y-3 p-6">
                  <p role="alert" className="text-sm text-rose-600">
                    {policyClientError}
                  </p>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={retryPolicyClientLoad}
                  >
                    Повторить загрузку
                  </button>
                </div>
              ) : (
                <AddPolicyForm
                  key={policyPrefill?.recognition?.stage === 'completed' ? 'prefilled' : 'pending'}
                  requiresManualReview={policyPrefill?.recognition?.requiresReview}
                  salesChannels={salesChannels}
                  initialValues={policyPrefill?.values}
                  isEditing={false}
                  initialInsuranceCompanyName={policyPrefill?.insuranceCompanyName}
                  initialInsuranceTypeName={policyPrefill?.insuranceTypeName}
                  initialMortgageBankName={policyPrefill?.mortgageBankName}
                  defaultCounterparty={policyDefaultCounterparty}
                  executorName={policyDealExecutorName}
                  clients={clients}
                  onRequestAddClient={() => openClientModal()}
                  onDirtyChange={setIsAddPolicyDirty}
                  onSubmit={(values) => handleAddPolicy(policyDealId, values)}
                  onCancel={() => {
                    void requestClosePolicyModal();
                  }}
                />
              )}
            </PolicyRecognitionLayout>
          </FormModal>
        )}

        {editingPolicy && (
          <FormModal
            isOpen
            title="Редактировать полис"
            onClose={() => {
              void requestCloseEditingPolicyModal();
            }}
            size="xl"
            zIndex={APP_OVERLAY_MODAL_Z_INDEX}
            closeOnOverlayClick={false}
            panelClassName="flex max-h-[92vh] flex-col overflow-hidden"
            bodyClassName="min-h-0 flex-1 overflow-hidden p-0"
            bodyScrollable={false}
          >
            <AddPolicyForm
              salesChannels={salesChannels}
              initialValues={editingPolicyInitialValues}
              isEditing
              initialInsuranceCompanyName={editingPolicy.insuranceCompany}
              initialInsuranceTypeName={editingPolicy.insuranceType}
              executorName={editingPolicyExecutorName}
              clients={clients}
              onRequestAddClient={() => openClientModal()}
              onDirtyChange={setIsEditPolicyDirty}
              onSubmit={(values) => handleUpdatePolicy(editingPolicy.id, values)}
              onCancel={() => {
                void requestCloseEditingPolicyModal();
              }}
            />
          </FormModal>
        )}

        {paymentModal && (
          <PaymentModal
            isOpen
            title="Редактировать платёж"
            payment={payments.find((p) => p.id === paymentModal.paymentId)}
            zIndex={APP_OVERLAY_MODAL_Z_INDEX}
            onSubmit={(values) => handleUpdatePayment(paymentModal.paymentId!, values)}
            onClose={() => setPaymentModal(null)}
          />
        )}

        {financialRecordModal && (
          <FinancialRecordModal
            isOpen
            title="Редактировать запись"
            paymentId={financialRecordModal.paymentId!}
            record={financialRecords.find((r) => r.id === financialRecordModal.recordId)}
            zIndex={APP_OVERLAY_MODAL_Z_INDEX}
            onClose={() => setFinancialRecordModal(null)}
            onSubmit={(values) =>
              handleUpdateFinancialRecord(financialRecordModal.recordId!, values)
            }
          />
        )}

        {isClientModalOverlayOpen && (
          <FormModal
            isOpen
            title="Новый клиент"
            onClose={closeClientModal}
            zIndex={APP_OVERLAY_MODAL_Z_INDEX}
          >
            <ClientForm clients={clients} onSubmit={handleAddClient} />
          </FormModal>
        )}
      </>
    </Suspense>
  );
};
