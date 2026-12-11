import type {
  DealStatus,
  FinancialRecord,
  Payment,
  Policy,
  PolicyRecognitionResult,
} from '../../../types';
import { formatCurrencyRu } from '../../../utils/formatting';

const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_FORMAT_OPTIONS = {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
} satisfies Intl.DateTimeFormatOptions;
const DATE_FORMATTER = new Intl.DateTimeFormat('ru-RU', DATE_FORMAT_OPTIONS);
const CALENDAR_DATE_FORMATTER = new Intl.DateTimeFormat('ru-RU', {
  ...DATE_FORMAT_OPTIONS,
  timeZone: 'UTC',
});

export const statusLabels: Record<DealStatus, string> = {
  open: 'В работе',
  won: 'Выиграна',
  lost: 'Закрыта (проигрыш)',
  on_hold: 'На паузе',
};

export const closedDealStatuses: DealStatus[] = ['won', 'lost'];

export const DEAL_TABS = [
  { id: 'overview', label: 'Обзор' },
  { id: 'data_people', label: 'Люди' },
  { id: 'data_vehicles', label: 'Машины' },
  { id: 'data_mortgages', label: 'Ипотека' },
  { id: 'requests', label: 'Заявки' },
  { id: 'tasks', label: 'Задачи' },
  { id: 'quotes', label: 'Расчёты' },
  { id: 'recognition', label: 'Распознавание полиса' },
  { id: 'policies', label: 'Полисы' },
  { id: 'chat', label: 'Чат' },
  { id: 'files', label: 'Файлы' },
  { id: 'events', label: 'События' },
  { id: 'history', label: 'История изменений' },
] as const;

export type DealTabId = (typeof DEAL_TABS)[number]['id'];

export const isDealTabId = (value: string | null | undefined): value is DealTabId =>
  DEAL_TABS.some((tab) => tab.id === value);

export const DEAL_TAB_GROUPS = [
  { id: 'overview', label: 'Обзор', tabs: ['overview'] },
  { id: 'work', label: 'Работа', tabs: ['tasks', 'quotes'] },
  { id: 'policies', label: 'Полисы и финансы', tabs: ['policies'] },
  { id: 'documents', label: 'Документы', tabs: ['files', 'recognition'] },
  { id: 'activity', label: 'Активность', tabs: ['chat', 'events', 'history'] },
  { id: 'requests', label: 'Заявки', tabs: ['requests'] },
  { id: 'data', label: 'Данные', tabs: ['data_people', 'data_vehicles', 'data_mortgages'] },
] as const satisfies ReadonlyArray<{
  id: string;
  label: string;
  tabs: readonly DealTabId[];
}>;

export type DealTabGroupId = (typeof DEAL_TAB_GROUPS)[number]['id'];

export const getDealTabGroup = (tabId: DealTabId) =>
  DEAL_TAB_GROUPS.find((group) => group.tabs.some((tab) => tab === tabId)) ?? DEAL_TAB_GROUPS[0];

export const formatDate = (value?: string | null) => {
  if (!value) {
    return '—';
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return '—';
  }
  const formatter = CALENDAR_DATE.test(value) ? CALENDAR_DATE_FORMATTER : DATE_FORMATTER;
  return formatter.format(parsed);
};

export const formatDateTime = (value?: string | null) => {
  if (!value) {
    return '—';
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return '—';
  }
  return parsed.toLocaleString('ru-RU');
};

export function getTwoMonthCutoff(today: Date): number {
  const month = today.getMonth() - 2;
  const year = today.getFullYear();
  const lastDay = new Date(year, month + 1, 0).getDate();
  return new Date(year, month, Math.min(today.getDate(), lastDay)).getTime();
}

export const QUICK_NEXT_CONTACT_OPTIONS = [
  { label: 'Завтра', days: 1 },
  { label: 'Через 2 дня', days: 2 },
  { label: 'Неделя', days: 7 },
] as const;

export const getDatePlusDays = (days: number) => {
  const target = new Date();
  target.setDate(target.getDate() + days);
  const year = target.getFullYear();
  const month = String(target.getMonth() + 1).padStart(2, '0');
  const day = String(target.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

export const formatCurrency = (value?: string) => formatCurrencyRu(value ?? 0);

export const formatDriveDate = (value?: string | null) => {
  if (!value) {
    return '—';
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return '—';
  }
  return parsed.toLocaleString('ru-RU');
};

export const formatDriveFileSize = (bytes?: number | null) => {
  if (bytes === undefined || bytes === null) {
    return '-';
  }
  if (bytes === 0) {
    return '0 Б';
  }
  const k = 1024;
  const sizes = ['Б', 'КБ', 'МБ', 'ГБ'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1);
  return `${(bytes / Math.pow(k, i)).toFixed(1).replace(/\.0$/, '')} ${sizes[i]}`;
};

export const formatDeletedAt = (value?: string | null) => {
  if (!value) {
    return '—';
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return '—';
  }
  return parsed.toLocaleString('ru-RU');
};

export const getUserDisplayName = (user: {
  firstName?: string | null;
  lastName?: string | null;
  username: string;
}) => {
  const fullName = [user.firstName, user.lastName].filter(Boolean).join(' ').trim();
  return fullName || user.username;
};

export const getDriveItemIcon = (isFolder: boolean) => (isFolder ? '📁' : '📄');

export type PolicySortKey =
  | 'number'
  | 'insuranceCompany'
  | 'insuranceType'
  | 'client'
  | 'salesChannel'
  | 'startDate'
  | 'endDate'
  | 'transport';

export const getPolicyTransportSummary = (policy: Policy) =>
  policy.isVehicle
    ? `${policy.brand || '—'} / ${policy.model || '—'} / ${policy.vin || '—'}`
    : 'Без транспорта';

export const getPolicySortValue = (policy: Policy, key: PolicySortKey) => {
  switch (key) {
    case 'number':
      return policy.number ?? '';
    case 'insuranceCompany':
      return policy.insuranceCompany ?? '';
    case 'insuranceType':
      return policy.insuranceType ?? '';
    case 'client':
      return policy.clientName ?? policy.insuredClientName ?? policy.clientId ?? '';
    case 'salesChannel':
      return policy.salesChannelName ?? policy.salesChannel ?? '';
    case 'startDate':
      return policy.startDate ? new Date(policy.startDate).getTime() : 0;
    case 'endDate':
      return policy.endDate ? new Date(policy.endDate).getTime() : 0;
    case 'transport':
      return getPolicyTransportSummary(policy);
    default:
      return '';
  }
};

export const formatRecognitionSummary = (result: PolicyRecognitionResult) => {
  if (result.status === 'parsed') {
    return 'Полис распознан, можно перейти к заполнению.';
  }
  return result.message ?? 'Ошибка при распознавании полиса';
};

const isPaymentDeleted = (payment: Payment) => Boolean(payment.deletedAt);
const isRecordDeleted = (record: FinancialRecord) => Boolean(record.deletedAt);
const hasPaymentBeenPaid = (payment: Payment) => Boolean((payment.actualDate ?? '').trim());
const hasRecordBeenPaid = (record: FinancialRecord) => Boolean((record.date ?? '').trim());

export const hasUnpaidPayment = (payment: Payment) =>
  payment.kind !== 'pkv' && !isPaymentDeleted(payment) && !hasPaymentBeenPaid(payment);

export const getPaymentFinancialRecords = (
  payment: Payment,
  allFinancialRecords: FinancialRecord[],
) => {
  if (payment.financialRecords && payment.financialRecords.length > 0) {
    return payment.financialRecords;
  }
  return allFinancialRecords.filter((record) => record.paymentId === payment.id);
};

export const hasUnpaidRecord = (payment: Payment, allFinancialRecords: FinancialRecord[]) => {
  if (isPaymentDeleted(payment)) {
    return false;
  }
  const records = getPaymentFinancialRecords(payment, allFinancialRecords);
  return records.some((record) => !isRecordDeleted(record) && !hasRecordBeenPaid(record));
};

export const hasUnpaidFinancialActivity = (
  payment: Payment,
  allFinancialRecords: FinancialRecord[],
) => {
  return hasUnpaidPayment(payment) || hasUnpaidRecord(payment, allFinancialRecords);
};

export const policyHasUnpaidActivity = (
  policyId: string,
  paymentsByPolicyMap: Map<string, Payment[]>,
  allFinancialRecords: FinancialRecord[],
) => {
  const policyPayments = paymentsByPolicyMap.get(policyId) ?? [];
  return policyPayments.some((payment) => hasUnpaidFinancialActivity(payment, allFinancialRecords));
};

export const policyHasUnpaidPayments = (
  policyId: string,
  paymentsByPolicyMap: Map<string, Payment[]>,
) => {
  const policyPayments = paymentsByPolicyMap.get(policyId) ?? [];
  return policyPayments.some((payment) => hasUnpaidPayment(payment));
};

export const policyHasUnpaidRecords = (
  policyId: string,
  paymentsByPolicyMap: Map<string, Payment[]>,
  allFinancialRecords: FinancialRecord[],
) => {
  const policyPayments = paymentsByPolicyMap.get(policyId) ?? [];
  return policyPayments.some((payment) => hasUnpaidRecord(payment, allFinancialRecords));
};

const DEADLINE_STYLES = {
  neutral: { badge: 'bg-slate-100 border-slate-200', text: 'text-slate-600' },
  overdue: { badge: 'bg-rose-100 border-rose-300', text: 'text-rose-800' },
  today: { badge: 'bg-rose-50 border-rose-200', text: 'text-rose-700' },
  soon: { badge: 'bg-orange-50 border-orange-200', text: 'text-orange-700' },
  upcoming: { badge: 'bg-amber-50 border-amber-200', text: 'text-amber-800' },
  planned: { badge: 'bg-emerald-50 border-emerald-200', text: 'text-emerald-700' },
} as const;

const createDeadlineBadge = (label: string, tone: keyof typeof DEADLINE_STYLES) => {
  const style = DEADLINE_STYLES[tone];
  return { label, className: `${style.badge} ${style.text}`, textClassName: style.text };
};

const localCalendarDay = (date: Date) =>
  Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());

export const getDealDeadlineBadge = (value?: string | null, neutral = false) => {
  if (!value) return createDeadlineBadge('Нет срока', 'neutral');
  const deadline = new Date(value);
  if (Number.isNaN(deadline.getTime())) return createDeadlineBadge('Нет срока', 'neutral');

  const formattedDate = formatDate(value);
  if (neutral) return createDeadlineBadge(formattedDate, 'neutral');

  // Compare calendar days, including across daylight-saving changes.
  const deadlineDay = CALENDAR_DATE.test(value) ? deadline.getTime() : localCalendarDay(deadline);
  const diffDays = (deadlineDay - localCalendarDay(new Date())) / 86_400_000;
  if (diffDays < 0) return createDeadlineBadge(`Просрочено: ${formattedDate}`, 'overdue');
  if (diffDays === 0) return createDeadlineBadge(`Сегодня: ${formattedDate}`, 'today');
  if (diffDays <= 3) return createDeadlineBadge(`Скоро: ${formattedDate}`, 'soon');
  if (diffDays <= 14) return createDeadlineBadge(`До 2 недель: ${formattedDate}`, 'upcoming');
  return createDeadlineBadge(formattedDate, 'planned');
};

export const getDeadlineTone = (value?: string | null) => getDealDeadlineBadge(value).textClassName;
