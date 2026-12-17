import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';

import {
  APIError,
  createPolicyDraft,
  deletePolicy,
  fetchClientById,
  fetchPolicy,
  fetchPayments,
  movePolicy,
  updatePolicyDraft,
  updatePolicyRenewed,
} from '../../api';
import type { PolicyDraftSaveResult } from '../../api';
import type { ModalType } from '../../components/app/types';
import type { PolicyFormValues } from '../../components/forms/addPolicy/types';
import type {
  Client,
  Deal,
  Payment,
  Policy,
  PolicyRecognitionContext,
  SalesChannel,
  Statement,
} from '../../types';
import { formatErrorMessage } from '../../utils/formatErrorMessage';
import { buildPolicyRecognitionDraft } from './policyActionHelpers';
import type { useAppData } from '../useAppData';

type UpdateAppData = ReturnType<typeof useAppData>['updateAppData'];
interface UsePolicyActionsParams {
  clients: Client[];
  dealsById: Map<string, Deal>;
  policies: Policy[];
  payments: Payment[];
  statements: Statement[];
  salesChannels: SalesChannel[];
  setModal: Dispatch<SetStateAction<ModalType>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setIsSyncing: Dispatch<SetStateAction<boolean>>;
  updateAppData: UpdateAppData;
  invalidateDealsCache: () => void;
  invalidateDealPoliciesCache: (dealId?: string | null) => void;
  loadDealPolicies: (dealId: string, options?: { force?: boolean }) => Promise<void>;
  mergeDealWithHydratedQuotes: (incomingDeal: Deal, existingDeal?: Deal | null) => Deal;
  refreshCurrentDeals: () => Promise<Deal[]>;
  syncDealsByIds: (dealIds: (string | null | undefined)[]) => Promise<void>;
  selectDealById: (dealId: string) => void;
  notifyDealEventsChanged: (dealIds: (string | null | undefined)[]) => void;
  adjustPaymentsTotals: <
    T extends { id: string; paymentsTotal?: string | null; paymentsPaid?: string | null },
  >(
    items: T[],
    targetId: string | undefined | null,
    totalDelta: number,
    paidDelta: number,
  ) => T[];
}

export const usePolicyActions = ({
  clients,
  dealsById,
  policies,
  salesChannels,
  setModal,
  setError,
  setIsSyncing,
  updateAppData,
  invalidateDealsCache,
  invalidateDealPoliciesCache,
  loadDealPolicies,
  refreshCurrentDeals,
  syncDealsByIds,
  selectDealById,
  notifyDealEventsChanged,
}: UsePolicyActionsParams) => {
  const [policyDealId, setPolicyDealId] = useState<string | null>(null);
  const activeRecognition = useRef<AbortSignal | null>(null);
  const [policyPrefill, setPolicyPrefill] = useState<{
    recognition?: PolicyRecognitionContext;
    values?: PolicyFormValues;
    insuranceCompanyName?: string;
    insuranceTypeName?: string;
    mortgageBankName?: string;
  } | null>(null);
  const [policyDefaultCounterparty, setPolicyDefaultCounterparty] = useState<string | undefined>(
    undefined,
  );
  const [policySourceFileIds, setPolicySourceFileIds] = useState<string[]>([]);
  const [editingPolicy, setEditingPolicy] = useState<Policy | null>(null);
  const [isPolicyClientLoading, setIsPolicyClientLoading] = useState(false);
  const [policyClientError, setPolicyClientError] = useState<string | null>(null);
  const [policyClientLoadAttempt, setPolicyClientLoadAttempt] = useState(0);
  const [policyClientId, setPolicyClientId] = useState<string | undefined>();

  const retryPolicyClientLoad = useCallback(() => {
    setIsPolicyClientLoading(true);
    setPolicyClientError(null);
    setPolicyDefaultCounterparty(undefined);
    setPolicyClientLoadAttempt((attempt) => attempt + 1);
  }, []);

  useEffect(() => {
    if (!policyDealId) return;
    if (!policyClientId) {
      setPolicyClientError('Не удалось определить клиента сделки. Откройте сделку заново.');
      setIsPolicyClientLoading(false);
      return;
    }
    const controller = new AbortController();
    void fetchClientById(policyClientId, { signal: controller.signal })
      .then((client) => {
        if (controller.signal.aborted) return;
        const name = client.isCounterparty
          ? client.name
          : client.referredBy && !client.referredByDeleted
            ? client.referredByName
            : undefined;
        setPolicyDefaultCounterparty(name?.trim() || undefined);
        setPolicyClientError(null);
        setIsPolicyClientLoading(false);
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        setPolicyClientError(formatErrorMessage(error, 'Не удалось загрузить клиента сделки.'));
        setIsPolicyClientLoading(false);
      });
    return () => controller.abort();
  }, [policyDealId, policyClientId, policyClientLoadAttempt]);

  const closePolicyModal = useCallback(() => {
    activeRecognition.current = null;
    setPolicyDealId(null);
    setPolicyClientId(undefined);
    setPolicyPrefill(null);
    setPolicyDefaultCounterparty(undefined);
    setPolicySourceFileIds([]);
    setIsPolicyClientLoading(false);
    setPolicyClientError(null);
  }, []);

  const recognitionSession = policyPrefill?.recognition?.session;
  useEffect(() => {
    if (!recognitionSession) return;
    const onAbort = () => {
      if (activeRecognition.current === recognitionSession) closePolicyModal();
    };
    if (recognitionSession.aborted) onAbort();
    recognitionSession.addEventListener('abort', onAbort);
    return () => recognitionSession.removeEventListener('abort', onAbort);
  }, [closePolicyModal, recognitionSession]);

  const mergePolicyDraftResult = useCallback(
    ({ policy, payments: draftPayments }: PolicyDraftSaveResult) => {
      updateAppData((prev) => {
        const paymentIds = new Set(draftPayments.map((payment) => payment.id));
        const draftRecords = draftPayments.flatMap((payment) => payment.financialRecords ?? []);
        const recordIds = new Set(draftRecords.map((record) => record.id));
        const existingPolicyIndex = prev.policies.findIndex((item) => item.id === policy.id);
        const policies =
          existingPolicyIndex >= 0
            ? prev.policies.map((item) => (item.id === policy.id ? policy : item))
            : [policy, ...prev.policies];

        return {
          policies,
          payments: [
            ...draftPayments,
            ...prev.payments.filter(
              (payment) => payment.policyId !== policy.id && !paymentIds.has(payment.id),
            ),
          ],
          financialRecords: [
            ...draftRecords,
            ...prev.financialRecords.filter(
              (record) => !recordIds.has(record.id) && !paymentIds.has(record.paymentId),
            ),
          ],
        };
      });
    },
    [updateAppData],
  );

  const resolvePolicy = useCallback(
    async (policyId: string) =>
      policies.find((policy) => policy.id === policyId) ?? fetchPolicy(policyId),
    [policies],
  );

  const handlePolicyDraftReady = useCallback(
    (
      dealId: string,
      parsed: Record<string, unknown> | null,
      _fileName?: string | null,
      fileId?: string | null,
      parsedFileIds?: string[],
      recognition?: PolicyRecognitionContext,
    ) => {
      if (recognition && !recognition.open && recognition.session !== activeRecognition.current)
        return;
      if (!recognition && !parsed) return;
      if (!recognition || recognition.open) {
        activeRecognition.current = recognition?.session ?? null;
        setPolicyDealId(dealId);
        setPolicyClientId(dealsById.get(dealId)?.clientId);
        retryPolicyClientLoad();
        setPolicySourceFileIds([]);
      }
      if (!parsed) {
        setPolicyPrefill({ recognition });
        return;
      }
      const draft = buildPolicyRecognitionDraft({
        parsed,
        clients,
        salesChannels,
        fileId,
        parsedFileIds,
      });
      if (!draft) {
        return;
      }
      setPolicySourceFileIds(draft.sourceFileIds);
      setPolicyPrefill({
        recognition,
        values: draft.values,
        insuranceCompanyName: draft.insuranceCompanyName,
        insuranceTypeName: draft.insuranceTypeName,
        mortgageBankName: draft.mortgageBankName,
      });
    },
    [clients, dealsById, salesChannels, retryPolicyClientLoad],
  );

  const handleRequestAddPolicy = useCallback(
    (dealId: string) => {
      activeRecognition.current = null;
      retryPolicyClientLoad();
      setPolicyClientId(dealsById.get(dealId)?.clientId);
      setPolicyPrefill(null);
      setPolicySourceFileIds([]);
      setPolicyDealId(dealId);
    },
    [dealsById, retryPolicyClientLoad],
  );

  const handleRequestEditPolicy = useCallback(
    async (policy: Policy) => {
      setModal(null);
      closePolicyModal();
      setIsSyncing(true);
      try {
        const hydratedPayments = await fetchPayments({
          policy: policy.id,
          include_financial_records: true,
        });
        const hydratedRecords = hydratedPayments.flatMap(
          (payment) => payment.financialRecords ?? [],
        );
        updateAppData((prev) => {
          const hydratedPaymentIds = new Set(hydratedPayments.map((payment) => payment.id));
          const hydratedRecordIds = new Set(hydratedRecords.map((record) => record.id));
          return {
            payments: [
              ...hydratedPayments,
              ...prev.payments.filter((payment) => !hydratedPaymentIds.has(payment.id)),
            ],
            financialRecords: [
              ...hydratedRecords,
              ...prev.financialRecords.filter((record) => !hydratedRecordIds.has(record.id)),
            ],
          };
        });
      } catch (error) {
        setError(formatErrorMessage(error, 'Не удалось загрузить платежи полиса.'));
        throw error;
      } finally {
        setIsSyncing(false);
      }
      setEditingPolicy(policy);
    },
    [closePolicyModal, setError, setIsSyncing, setModal, updateAppData],
  );

  const handleAddPolicy = useCallback(
    async (dealId: string, values: PolicyFormValues) => {
      const stage = policyPrefill?.recognition?.stage;
      if (stage && stage !== 'completed' && stage !== 'failed') return;
      invalidateDealsCache();
      invalidateDealPoliciesCache(dealId);
      setIsSyncing(true);
      const sourceFileIds = policySourceFileIds;
      const sourceFileId = sourceFileIds[0];
      try {
        const result = await createPolicyDraft({
          dealId,
          ...values,
          sourceFileId,
          sourceFileIds: sourceFileIds.length ? sourceFileIds : undefined,
        });
        policyPrefill?.recognition?.onSaved();
        mergePolicyDraftResult(result);

        let refreshFailed = false;
        try {
          await syncDealsByIds([dealId]);
          selectDealById(dealId);
        } catch (refreshErr) {
          setError(
            refreshErr instanceof Error ? refreshErr.message : 'Не удалось обновить данные сделки',
          );
          refreshFailed = true;
        }

        try {
          await loadDealPolicies(dealId, { force: true });
          notifyDealEventsChanged([dealId]);
        } catch (refreshErr) {
          setError(
            refreshErr instanceof Error ? refreshErr.message : 'Не удалось обновить список полисов',
          );
          refreshFailed = true;
        }
        try {
          await refreshCurrentDeals();
        } catch (refreshErr) {
          setError(
            refreshErr instanceof Error ? refreshErr.message : 'Не удалось обновить список сделок',
          );
          refreshFailed = true;
        }

        if (!refreshFailed) {
          closePolicyModal();
        }
      } catch (err) {
        setError(formatErrorMessage(err, 'Не удалось сохранить полис'));
        throw err;
      } finally {
        setIsSyncing(false);
      }
    },
    [
      closePolicyModal,
      invalidateDealPoliciesCache,
      invalidateDealsCache,
      loadDealPolicies,
      mergePolicyDraftResult,
      policyPrefill,
      policySourceFileIds,
      refreshCurrentDeals,
      selectDealById,
      setError,
      setIsSyncing,
      notifyDealEventsChanged,
      syncDealsByIds,
    ],
  );

  const handleUpdatePolicy = useCallback(
    async (policyId: string, values: PolicyFormValues) => {
      setIsSyncing(true);
      invalidateDealsCache();
      try {
        const currentPolicy = await resolvePolicy(policyId);
        invalidateDealPoliciesCache(currentPolicy.dealId);
        const result = await updatePolicyDraft(policyId, values);
        mergePolicyDraftResult(result);

        if (currentPolicy.dealId) {
          await syncDealsByIds([currentPolicy.dealId]);
          await loadDealPolicies(currentPolicy.dealId, { force: true });
          notifyDealEventsChanged([currentPolicy.dealId]);
          void refreshCurrentDeals().catch(() => undefined);
        }
        setEditingPolicy(null);
      } catch (err) {
        const message =
          err instanceof APIError
            ? err.message
            : err instanceof Error
              ? err.message
              : 'Не удалось обновить полис.';
        setError(message);
        throw err;
      } finally {
        setIsSyncing(false);
      }
    },
    [
      invalidateDealPoliciesCache,
      invalidateDealsCache,
      loadDealPolicies,
      mergePolicyDraftResult,
      notifyDealEventsChanged,
      refreshCurrentDeals,
      resolvePolicy,
      setError,
      setIsSyncing,
      syncDealsByIds,
    ],
  );

  const handleDeletePolicy = useCallback(
    async (policyId: string) => {
      try {
        const targetPolicy = await resolvePolicy(policyId);
        const targetDealId = targetPolicy.dealId;
        invalidateDealsCache();
        invalidateDealPoliciesCache(targetDealId);
        await deletePolicy(policyId);
        updateAppData((prev) => {
          const removedPaymentIds = new Set<string>();
          const remainingPayments = prev.payments.filter((payment) => {
            const shouldRemove = payment.policyId === policyId;
            if (shouldRemove) {
              removedPaymentIds.add(payment.id);
            }
            return !shouldRemove;
          });
          return {
            policies: prev.policies.filter((policy) => policy.id !== policyId),
            payments: remainingPayments,
            financialRecords: prev.financialRecords.filter(
              (record) => !removedPaymentIds.has(record.paymentId),
            ),
          };
        });
        if (targetDealId) {
          await syncDealsByIds([targetDealId]);
          await loadDealPolicies(targetDealId, { force: true });
          notifyDealEventsChanged([targetDealId]);
          void refreshCurrentDeals().catch(() => undefined);
        }
      } catch (err) {
        setError(formatErrorMessage(err, 'Не удалось удалить полис'));
        throw err;
      }
    },
    [
      invalidateDealPoliciesCache,
      invalidateDealsCache,
      loadDealPolicies,
      notifyDealEventsChanged,
      refreshCurrentDeals,
      resolvePolicy,
      setError,
      syncDealsByIds,
      updateAppData,
    ],
  );

  const handleMovePolicy = useCallback(
    async (policyId: string, targetDealId: string) => {
      setIsSyncing(true);
      invalidateDealsCache();
      try {
        const targetPolicy = await resolvePolicy(policyId);
        const sourceDealId = targetPolicy.dealId;
        if (sourceDealId === targetDealId) {
          throw new Error('Полис уже находится в выбранной сделке.');
        }
        invalidateDealPoliciesCache(sourceDealId);
        invalidateDealPoliciesCache(targetDealId);
        const updated = await movePolicy(policyId, targetDealId);
        const targetDeal = dealsById.get(targetDealId);
        updateAppData((prev) => ({
          policies: prev.policies.some((policy) => policy.id === updated.id)
            ? prev.policies.map((policy) => (policy.id === updated.id ? updated : policy))
            : [updated, ...prev.policies],
          payments: prev.payments.map((payment) =>
            payment.policyId === policyId
              ? {
                  ...payment,
                  dealId: targetDealId,
                  dealTitle: targetDeal?.title ?? updated.dealTitle ?? payment.dealTitle,
                  dealClientName:
                    targetDeal?.clientName ?? updated.clientName ?? payment.dealClientName,
                }
              : payment,
          ),
          financialRecords: prev.financialRecords.map((record) =>
            record.policyId === policyId
              ? {
                  ...record,
                  dealId: targetDealId,
                  dealTitle: targetDeal?.title ?? updated.dealTitle ?? record.dealTitle,
                  dealClientName:
                    targetDeal?.clientName ?? updated.clientName ?? record.dealClientName,
                }
              : record,
          ),
        }));
        await syncDealsByIds([sourceDealId, targetDealId]);
        await Promise.all(
          [sourceDealId, targetDealId]
            .filter((dealId): dealId is string => Boolean(dealId))
            .map((dealId) => loadDealPolicies(dealId, { force: true })),
        );
        notifyDealEventsChanged([sourceDealId, targetDealId]);
        void refreshCurrentDeals().catch(() => undefined);
      } catch (err) {
        setError(formatErrorMessage(err, 'Не удалось перенести полис'));
        throw err;
      } finally {
        setIsSyncing(false);
      }
    },
    [
      dealsById,
      invalidateDealPoliciesCache,
      invalidateDealsCache,
      loadDealPolicies,
      notifyDealEventsChanged,
      refreshCurrentDeals,
      resolvePolicy,
      setError,
      setIsSyncing,
      syncDealsByIds,
      updateAppData,
    ],
  );

  const handleUpdatePolicyRenewed = useCallback(
    async (policyId: string, isRenewed: boolean) => {
      setIsSyncing(true);
      invalidateDealsCache();
      try {
        const targetPolicy = await resolvePolicy(policyId);
        const targetDealId = targetPolicy.dealId;
        invalidateDealPoliciesCache(targetDealId);
        const updated = await updatePolicyRenewed(policyId, isRenewed);
        updateAppData((prev) => ({
          policies: prev.policies.some((policy) => policy.id === updated.id)
            ? prev.policies.map((policy) => (policy.id === updated.id ? updated : policy))
            : [updated, ...prev.policies],
        }));
        if (targetDealId) {
          await syncDealsByIds([targetDealId]);
          await loadDealPolicies(targetDealId, { force: true });
          notifyDealEventsChanged([targetDealId]);
          void refreshCurrentDeals().catch(() => undefined);
        }
      } catch (err) {
        setError(formatErrorMessage(err, 'Не удалось обновить признак продления полиса'));
        throw err;
      } finally {
        setIsSyncing(false);
      }
    },
    [
      invalidateDealPoliciesCache,
      invalidateDealsCache,
      loadDealPolicies,
      notifyDealEventsChanged,
      refreshCurrentDeals,
      resolvePolicy,
      setError,
      setIsSyncing,
      syncDealsByIds,
      updateAppData,
    ],
  );

  return {
    policyDealId,
    policyPrefill,
    policyDefaultCounterparty,
    isPolicyClientLoading,
    policyClientError,
    retryPolicyClientLoad,
    editingPolicy,
    setEditingPolicy,
    closePolicyModal,
    handlePolicyDraftReady,
    handleRequestAddPolicy,
    handleRequestEditPolicy,
    handleAddPolicy,
    handleUpdatePolicy,
    handleUpdatePolicyRenewed,
    handleDeletePolicy,
    handleMovePolicy,
    policyDealExecutorName: policyDealId
      ? (dealsById.get(policyDealId)?.executorName ?? null)
      : null,
    editingPolicyExecutorName: editingPolicy
      ? (dealsById.get(editingPolicy.dealId)?.executorName ?? null)
      : null,
  };
};
