export interface FinancialRecordDraft {
  id?: string;
  autoDefault?: boolean;
  amount: string;
  date?: string;
  description?: string;
  source?: string;
  note?: string;
}

export const withoutFinancialRecordDate = (record: FinancialRecordDraft): FinancialRecordDraft => {
  const payload = { ...record };
  delete payload.date;
  return payload;
};

export interface PaymentDraft {
  missingRecognizedDate?: boolean;
  id?: string;
  kind?: 'premium' | 'pkv';
  autoDefault?: boolean;
  autoScheduledDate?: boolean;
  amount: string;
  description?: string;
  scheduledDate?: string;
  actualDate?: string;
  incomes: FinancialRecordDraft[];
  expenses: FinancialRecordDraft[];
}

export interface PolicyFormValues {
  number: string;
  insuranceCompanyId: string;
  insuranceTypeId: string;
  isVehicle: boolean;
  brand?: string;
  model?: string;
  vin?: string;
  deductible?: number | null;
  officialDealer?: boolean | null;
  gap?: boolean | null;
  mortgageBankId?: string | null;
  loanAgreementNumber?: string | null;
  counterparty?: string;
  note?: string;
  salesChannelId?: string;
  startDate?: string | null;
  endDate?: string | null;
  payments: PaymentDraft[];
  clientId?: string;
  clientName?: string;
}

export const createEmptyRecord = (amount = '0', note = ''): FinancialRecordDraft => ({
  amount,
  date: '',
  description: '',
  source: '',
  note,
});

export const createEmptyPayment = (): PaymentDraft => ({
  kind: 'premium',
  amount: '0',
  description: '',
  scheduledDate: '',
  actualDate: '',
  incomes: [],
  expenses: [],
});

export const createPaymentWithDefaultIncome = (note?: string): PaymentDraft => ({
  ...createEmptyPayment(),
  incomes: [{ ...createEmptyRecord('0', note ?? ''), autoDefault: true }],
});
