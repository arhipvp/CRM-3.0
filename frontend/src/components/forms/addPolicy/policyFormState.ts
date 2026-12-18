import {
  createPaymentWithDefaultIncome,
  type FinancialRecordDraft,
  type PaymentDraft,
  type PolicyFormValues,
} from './types';
import { buildCommissionIncomeNote } from '../../../utils/financialRecordNotes';
import { applyFinanceDefaults, buildDefaultPaymentExpenses } from './financeDefaults';
export { buildDefaultPaymentExpenses } from './financeDefaults';

interface PolicyFormSnapshotInput {
  number: string;
  insuranceCompanyId: string;
  insuranceTypeId: string;
  isVehicle: boolean;
  brand: string;
  model: string;
  vin: string;
  deductible: string;
  officialDealer: boolean | null;
  gap: boolean | null;
  mortgageBankId: string;
  loanAgreementNumber: string;
  counterparty: string;
  note: string;
  salesChannelId: string;
  startDate: string;
  endDate: string;
  policyClientId: string;
  clientQuery: string;
  payments: PaymentDraft[];
}

const normalizeRecord = (record: FinancialRecordDraft) => ({
  id: record.id ?? '',
  autoDefault: record.autoDefault,
  amount: record.amount ?? '',
  date: record.date ?? '',
  description: record.description ?? '',
  source: record.source ?? '',
  note: record.note ?? '',
});

const normalizePayment = (payment: PaymentDraft) => ({
  id: payment.id ?? '',
  kind: payment.kind ?? 'premium',
  autoDefault: payment.autoDefault,
  autoScheduledDate: payment.autoScheduledDate,
  missingRecognizedDate: payment.missingRecognizedDate,
  amount: payment.amount ?? '',
  description: payment.description ?? '',
  scheduledDate: payment.scheduledDate ?? '',
  actualDate: payment.actualDate ?? '',
  incomes: (payment.incomes ?? []).map(normalizeRecord),
  expenses: (payment.expenses ?? []).map(normalizeRecord),
});

export const buildPolicyFormSnapshot = (input: PolicyFormSnapshotInput) =>
  JSON.stringify({
    number: input.number,
    insuranceCompanyId: input.insuranceCompanyId,
    insuranceTypeId: input.insuranceTypeId,
    isVehicle: input.isVehicle,
    brand: input.brand,
    model: input.model,
    vin: input.vin,
    deductible: input.deductible,
    officialDealer: input.officialDealer,
    gap: input.gap,
    mortgageBankId: input.mortgageBankId,
    loanAgreementNumber: input.loanAgreementNumber,
    counterparty: input.counterparty,
    note: input.note,
    salesChannelId: input.salesChannelId,
    startDate: input.startDate,
    endDate: input.endDate,
    policyClientId: input.policyClientId,
    clientQuery: input.clientQuery,
    payments: input.payments.map(normalizePayment),
  });

export const normalizeCreateFormPayments = ({
  payments,
  defaultCounterparty,
  executorName,
}: {
  payments: PaymentDraft[];
  defaultCounterparty?: string;
  executorName?: string | null;
}) =>
  payments.map((payment) => {
    const expenses = payment.expenses?.length
      ? [...payment.expenses]
      : buildDefaultPaymentExpenses(defaultCounterparty, executorName);
    for (const expense of buildDefaultPaymentExpenses(defaultCounterparty)) {
      if (!expenses.some((existing) => existing.note?.trim() === expense.note)) {
        expenses.push(expense);
      }
    }
    return { ...payment, incomes: payment.incomes ?? [], expenses };
  });

export const buildInitialPolicyFormSnapshot = ({
  initialValues,
  fieldIssues,
  isEditing,
  defaultCounterparty,
  executorName,
  salesChannelName,
  insuranceTypeName,
}: {
  initialValues?: PolicyFormValues;
  fieldIssues?: string[];
  salesChannelName?: string;
  insuranceTypeName?: string;
  isEditing?: boolean;
  defaultCounterparty?: string;
  executorName?: string | null;
}) => {
  if (initialValues) {
    return buildPolicyFormSnapshot({
      number: initialValues.number ?? '',
      insuranceCompanyId: initialValues.insuranceCompanyId ?? '',
      insuranceTypeId: initialValues.insuranceTypeId ?? '',
      isVehicle: initialValues.isVehicle,
      brand: initialValues.brand ?? '',
      model: initialValues.model ?? '',
      vin: initialValues.vin ?? '',
      deductible: fieldIssues?.includes('policy.deductible')
        ? ''
        : initialValues.deductible !== undefined && initialValues.deductible !== null
          ? String(initialValues.deductible)
          : '0',
      officialDealer: initialValues.officialDealer ?? null,
      gap: initialValues.gap ?? null,
      mortgageBankId: initialValues.mortgageBankId ?? '',
      loanAgreementNumber: initialValues.loanAgreementNumber ?? '',
      counterparty:
        (isEditing
          ? initialValues.counterparty
          : (defaultCounterparty ?? initialValues.counterparty)) ?? '',
      note: initialValues.note ?? '',
      salesChannelId: initialValues.salesChannelId ?? '',
      startDate: initialValues.startDate ?? '',
      endDate: initialValues.endDate ?? '',
      policyClientId: initialValues.clientId ?? '',
      clientQuery: initialValues.clientName ?? '',
      payments: isEditing
        ? (initialValues.payments ?? []).map((payment) => ({
            ...payment,
            incomes: payment.incomes ?? [],
            expenses: payment.expenses ?? [],
          }))
        : applyFinanceDefaults(
            normalizeCreateFormPayments({
              payments: (initialValues.payments ?? []).map((payment, index) =>
                fieldIssues?.includes(`payments.${index}.payment_date`)
                  ? { ...payment, missingRecognizedDate: true }
                  : payment,
              ),
              defaultCounterparty,
              executorName,
            }),
            {
              channel: salesChannelName,
              insuranceType: insuranceTypeName,
              counterparty: defaultCounterparty,
              executorName,
            },
          ),
    });
  }

  const defaultPayment = createPaymentWithDefaultIncome(buildCommissionIncomeNote());
  defaultPayment.expenses = buildDefaultPaymentExpenses(defaultCounterparty, executorName);

  return buildPolicyFormSnapshot({
    number: '',
    insuranceCompanyId: '',
    insuranceTypeId: '',
    isVehicle: false,
    brand: '',
    model: '',
    vin: '',
    deductible: '0',
    officialDealer: null,
    gap: null,
    mortgageBankId: '',
    loanAgreementNumber: '',
    counterparty: defaultCounterparty ?? '',
    note: '',
    salesChannelId: '',
    startDate: '',
    endDate: '',
    policyClientId: '',
    clientQuery: '',
    payments: [defaultPayment],
  });
};
