import type React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Client, Deal, Payment, Policy } from '../../../../types';
import { fetchPolicyDriveFiles } from '../../../../api/drive';
import { PoliciesTab } from '../tabs/PoliciesTab';

vi.mock('../../../../api/drive', () => ({
  fetchPolicyDriveFiles: vi.fn(),
}));

const mockedFetchPolicyDriveFiles = vi.mocked(fetchPolicyDriveFiles);

const buildDeal = (): Deal => ({
  id: 'deal-1',
  title: 'Сделка',
  clientId: 'client-1',
  clientName: 'Клиент',
  status: 'open',
  createdAt: new Date().toISOString(),
  quotes: [],
  documents: [],
});

const buildPolicy = (overrides: Partial<Policy> = {}): Policy => ({
  id: overrides.id ?? 'policy-1',
  number: overrides.number ?? 'POL-1',
  dealId: overrides.dealId ?? 'deal-1',
  insuranceCompany: overrides.insuranceCompany ?? 'Alpha',
  insuranceCompanyId: overrides.insuranceCompanyId ?? 'company-1',
  insuranceType: overrides.insuranceType ?? 'OSAGO',
  insuranceTypeId: overrides.insuranceTypeId ?? 'type-1',
  isVehicle: overrides.isVehicle ?? false,
  brand: overrides.brand ?? 'Brand',
  model: overrides.model ?? 'Model',
  vin: overrides.vin ?? 'VIN1',
  status: overrides.status ?? 'active',
  computedStatus: overrides.computedStatus ?? 'problem',
  startDate: overrides.startDate ?? '2025-01-01',
  endDate: overrides.endDate ?? '2025-12-31',
  createdAt: overrides.createdAt ?? new Date().toISOString(),
  updatedAt: overrides.updatedAt ?? new Date().toISOString(),
  paymentsPaid: overrides.paymentsPaid ?? '120',
  paymentsTotal: overrides.paymentsTotal ?? '300',
  counterparty: overrides.counterparty ?? '',
  dealTitle: overrides.dealTitle ?? 'Сделка #1',
  clientId: overrides.clientId ?? 'client-1',
  clientName: overrides.clientName ?? 'Client',
  salesChannel: overrides.salesChannel ?? '',
  driveFolderId: overrides.driveFolderId ?? null,
  note: overrides.note ?? '',
  isRenewed: overrides.isRenewed ?? false,
});

const buildPayment = (overrides: Partial<Payment> = {}): Payment => ({
  id: overrides.id ?? 'payment-1',
  policyId: overrides.policyId ?? 'policy-1',
  amount: overrides.amount ?? '100',
  description: overrides.description,
  note: overrides.note,
  scheduledDate: overrides.scheduledDate ?? null,
  actualDate: overrides.actualDate ?? null,
  financialRecords: overrides.financialRecords,
  createdAt: overrides.createdAt ?? new Date().toISOString(),
  updatedAt: overrides.updatedAt ?? new Date().toISOString(),
});

const setup = (overrides: Partial<React.ComponentProps<typeof PoliciesTab>> = {}) => {
  const setCreatingFinancialRecordContext = vi.fn();

  return render(
    <PoliciesTab
      selectedDeal={buildDeal()}
      sortedPolicies={[buildPolicy({ note: 'Тестовое примечание' })]}
      relatedPayments={[buildPayment()]}
      clients={[] as Client[]}
      onOpenClient={vi.fn()}
      policySortKey="startDate"
      policySortOrder="asc"
      setPolicySortKey={vi.fn()}
      setPolicySortOrder={vi.fn()}
      setEditingPaymentId={vi.fn()}
      setCreatingPaymentPolicyId={vi.fn()}
      setCreatingFinancialRecordContext={setCreatingFinancialRecordContext}
      setEditingFinancialRecordId={vi.fn()}
      onDeleteFinancialRecord={vi.fn().mockResolvedValue(undefined)}
      onDeletePayment={vi.fn().mockResolvedValue(undefined)}
      onRequestAddPolicy={vi.fn()}
      onDeletePolicy={vi.fn().mockResolvedValue(undefined)}
      onUpdatePolicyRenewed={vi.fn().mockResolvedValue(undefined)}
      onRequestEditPolicy={vi.fn()}
      {...overrides}
    />,
  );
};

describe('PoliciesTab', () => {
  beforeEach(() => {
    mockedFetchPolicyDriveFiles.mockReset();
  });

  it('renders policy files and folders as safe Drive links', async () => {
    const longFileName = 'Полис страхования с приложениями и дополнительными условиями.pdf';
    mockedFetchPolicyDriveFiles.mockResolvedValue({
      files: [
        {
          id: 'file-1',
          name: longFileName,
          mimeType: 'application/pdf',
          isFolder: false,
          webViewLink: 'https://drive.google.com/file/d/file-1/view',
        },
        {
          id: 'folder-1',
          name: 'Приложения',
          mimeType: 'application/vnd.google-apps.folder',
          isFolder: true,
          webViewLink: 'https://drive.google.com/drive/folders/folder-1',
        },
      ],
    });

    setup({
      sortedPolicies: [buildPolicy({ driveFolderId: 'drive-folder-1' })],
    });

    fireEvent.click(screen.getByRole('button', { name: 'Показать документы' }));
    const fileLink = await screen.findByRole('link', { name: longFileName });
    expect(fileLink).toHaveAttribute('href', 'https://drive.google.com/file/d/file-1/view');
    expect(fileLink).toHaveAttribute('target', '_blank');
    expect(fileLink).toHaveAttribute('rel', 'noopener noreferrer');
    expect(fileLink).toHaveAttribute('title', longFileName);
    expect(fileLink).toHaveClass('inline-flex', 'max-w-[8.5rem]', 'rounded-md');
    expect(screen.getByTestId('policy-documents-list')).toHaveClass('flex', 'flex-wrap', 'gap-1');

    const folderLink = screen.getByRole('link', { name: /Приложения/ });
    expect(folderLink).toHaveAttribute('href', 'https://drive.google.com/drive/folders/folder-1');
    expect(folderLink).toHaveAttribute('target', '_blank');
    expect(folderLink).toHaveAttribute('rel', 'noopener noreferrer');
    expect(folderLink).toHaveAttribute('title', 'Приложения');
  });

  it('shows empty and error document states for a policy', async () => {
    mockedFetchPolicyDriveFiles.mockResolvedValueOnce({ files: [] });
    const { rerender } = setup({
      sortedPolicies: [buildPolicy({ id: 'policy-empty', driveFolderId: 'drive-folder-empty' })],
    });

    fireEvent.click(screen.getByRole('button', { name: 'Показать документы' }));
    expect(await screen.findByText('Нет документов')).toBeInTheDocument();

    mockedFetchPolicyDriveFiles.mockRejectedValueOnce(new Error('Google Drive недоступен'));
    rerender(
      <PoliciesTab
        selectedDeal={buildDeal()}
        sortedPolicies={[buildPolicy({ id: 'policy-error', driveFolderId: 'drive-folder-error' })]}
        relatedPayments={[buildPayment()]}
        clients={[] as Client[]}
        onOpenClient={vi.fn()}
        policySortKey="startDate"
        policySortOrder="asc"
        setPolicySortKey={vi.fn()}
        setPolicySortOrder={vi.fn()}
        setEditingPaymentId={vi.fn()}
        setCreatingPaymentPolicyId={vi.fn()}
        setCreatingFinancialRecordContext={vi.fn()}
        setEditingFinancialRecordId={vi.fn()}
        onDeleteFinancialRecord={vi.fn().mockResolvedValue(undefined)}
        onDeletePayment={vi.fn().mockResolvedValue(undefined)}
        onRequestAddPolicy={vi.fn()}
        onDeletePolicy={vi.fn().mockResolvedValue(undefined)}
        onUpdatePolicyRenewed={vi.fn().mockResolvedValue(undefined)}
        onRequestEditPolicy={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Показать документы' }));

    expect(await screen.findByText('Не удалось загрузить документы')).toBeInTheDocument();
  });

  it('renders hierarchical ledger layout and readable problem status', () => {
    const onDealSelect = vi.fn();
    setup({
      onDealSelect,
      relatedPayments: [
        buildPayment({
          id: 'payment-1',
          amount: '2100',
          scheduledDate: '2025-02-28',
          actualDate: '2025-01-02',
          note: 'Оплата от клиента',
          financialRecords: [
            {
              id: 'record-paid',
              paymentId: 'payment-1',
              amount: '100',
              recordType: 'Доход',
              note: 'Комиссия',
              date: '2025-01-03',
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          ],
        }),
        buildPayment({
          id: 'payment-2',
          amount: '3500',
          scheduledDate: null,
          actualDate: null,
          financialRecords: [
            {
              id: 'record-unpaid',
              paymentId: 'payment-2',
              amount: '-30',
              recordType: 'Расход',
              note: '',
              date: null,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          ],
        }),
      ],
      sortedPolicies: [
        buildPolicy({
          note: 'Тестовое примечание',
          salesChannel: 'Перебоева',
          dealTitle: 'Сделка #1',
        }),
      ],
    });

    expect(screen.getByText('Номер полиса')).toBeInTheDocument();
    expect(screen.getByText('Основные данные')).toBeInTheDocument();
    expect(screen.getByText('Срок действия')).toBeInTheDocument();
    expect(screen.getByText('Платёж')).toBeInTheDocument();
    expect(screen.getByText('Финансовые записи')).toBeInTheDocument();
    expect(screen.getByText(/Оплачено \/ план/i)).toBeInTheDocument();
    const policiesTable = screen.getByRole('table', { name: 'Полисы сделки' });
    expect(policiesTable).toHaveClass('table-fixed');

    const statusBadge = screen.getByText('Есть неоплаченные записи');
    expect(statusBadge).toHaveAttribute(
      'title',
      'Есть финансовые записи без даты оплаты по платежам полиса',
    );

    const paidPaymentRow = screen.getByTitle(
      (title) => title.includes('28.02.2025') && title.includes('2'),
    );
    const unpaidPaymentRow = screen.getByTitle(
      (title) => title.includes('без плановой даты') && title.includes('₽'),
    );
    expect(paidPaymentRow.className).toContain('bg-emerald-50');
    expect(unpaidPaymentRow.className).toContain('bg-rose-50');

    const paidRecordRow = screen.getByTitle(
      (title) => title.includes('03.01.2025') && title.includes('Комиссия'),
    );
    const unpaidRecordRow = screen.getByTitle(
      (title) => title.includes('без даты выплаты') && title.includes('Без комментария'),
    );
    expect(paidRecordRow.className).toContain('bg-emerald-50');
    expect(unpaidRecordRow.className).toContain('bg-rose-50');
    expect(screen.getByTitle('Alpha, OSAGO, Перебоева')).toBeInTheDocument();
    const companyMeta = screen.getByTestId('policy-meta-policy-1');
    expect(companyMeta?.querySelector('span.rounded-full')).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Сделка #1' }));
    expect(onDealSelect).toHaveBeenCalledWith('deal-1');
  });

  it('separates client and deal and keeps policy actions visible with semantic colors', async () => {
    const onOpenClient = vi.fn().mockResolvedValue(undefined);
    const onRequestEditPolicy = vi.fn();
    const onDeletePolicy = vi.fn().mockResolvedValue(undefined);
    const setEditingPaymentId = vi.fn();
    const setCreatingPaymentPolicyId = vi.fn();
    const longClientName = 'Кашубина Ольга Константиновна';
    const dealTitle = 'Ипотека в Сбере';

    setup({
      onOpenClient,
      onRequestEditPolicy,
      onDeletePolicy,
      onMovePolicy: vi.fn().mockResolvedValue(undefined),
      setEditingPaymentId,
      setCreatingPaymentPolicyId,
      sortedPolicies: [
        buildPolicy({
          clientName: longClientName,
          dealTitle,
          note: '',
          salesChannel: 'Сбер',
        }),
      ],
    });

    const clientRow = screen.getByTestId('policy-client-policy-1');
    const dealRow = screen.getByTestId('policy-deal-policy-1');
    expect(clientRow).toHaveTextContent(longClientName);
    expect(clientRow).not.toHaveTextContent(dealTitle);
    expect(dealRow).toHaveTextContent(dealTitle);
    expect(screen.getByText('Без примечания')).toBeInTheDocument();
    expect(screen.getByText(/Оплачено \/ план/i)).toBeInTheDocument();

    const editButton = screen.getByRole('button', { name: 'Редактировать' });
    const moveButton = screen.getByRole('button', { name: 'Перенести' });
    const paymentButton = screen.getByRole('button', { name: '+ Платеж' });
    const renewButton = screen.getByRole('button', { name: 'Отметить продлённым' });
    const deleteButton = screen.getByRole('button', { name: 'Удалить' });
    expect(editButton).toHaveClass('btn-primary');
    expect(moveButton).toHaveClass('btn-quiet');
    expect(paymentButton).toHaveClass('btn-success');
    expect(renewButton).toHaveClass('btn-warning');
    expect(deleteButton).toHaveClass('btn-danger');

    fireEvent.click(screen.getByRole('button', { name: longClientName }));
    await waitFor(() => {
      expect(onOpenClient).toHaveBeenCalledWith('client-1');
      expect(screen.getByRole('button', { name: longClientName })).toBeEnabled();
    });
    fireEvent.click(editButton);
    expect(onRequestEditPolicy).toHaveBeenCalledWith(expect.objectContaining({ id: 'policy-1' }));
    fireEvent.click(paymentButton);
    expect(setEditingPaymentId).toHaveBeenCalledWith('new');
    expect(setCreatingPaymentPolicyId).toHaveBeenCalledWith('policy-1');
    fireEvent.click(deleteButton);
    expect(onDeletePolicy).toHaveBeenCalledWith('policy-1');
  });

  it('renders the policy summary as a 2 by 4 data-card grid with term and empty ledger', () => {
    setup({
      relatedPayments: [],
      sortedPolicies: [
        buildPolicy({
          clientName: 'Наталья Азизова',
          dealTitle: 'Ипотека Ж-К',
          insuranceCompany: 'Зетта Страхование',
          insuranceType: 'Ипотека. Жизнь',
          salesChannel: 'Чернышов, Пампаду',
          note: 'Без примечания',
          computedStatus: 'active',
          paymentsPaid: '2 007.54',
          paymentsTotal: '2 007.54',
          startDate: '2026-10-06',
          endDate: '2099-10-05',
        }),
      ],
    });

    [
      'Страхователь',
      'Сделка',
      'Страховая компания',
      'Продукт',
      'Партнёры',
      'Примечание',
      'Статус',
    ].forEach((label) => expect(screen.getByText(label)).toBeInTheDocument());
    expect(screen.getByText(/Оплачено \/ план/i)).toBeInTheDocument();
    expect(screen.getByTestId('policy-term-card')).toHaveTextContent('Дней до окончания');
    expect(screen.getByTestId('policy-term-card')).toHaveTextContent(/дн\./);
    expect(screen.getByTestId('policy-empty-ledger')).toHaveTextContent('Записей пока нет');
  });

  it('renders deal title as plain text when no callbacks provided', () => {
    setup({
      sortedPolicies: [buildPolicy({ dealTitle: 'Сделка без клика' })],
    });

    expect(screen.getByText('Сделка без клика')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Сделка без клика' })).toBeNull();
  });

  it('shows renewed badge in deal policies table', () => {
    setup({
      sortedPolicies: [
        buildPolicy({
          isRenewed: true,
        }),
      ],
    });

    expect(screen.queryByText('POL-1')).toBeNull();
    fireEvent.click(screen.getByLabelText('Показать продлённые'));

    expect(screen.getByText('Продлён')).toHaveAttribute('title', 'Полис отмечен как продлённый');
  });

  it('marks policy as renewed only after confirmation', async () => {
    const onUpdatePolicyRenewed = vi.fn().mockResolvedValue(undefined);
    setup({ onUpdatePolicyRenewed });

    fireEvent.click(screen.getByRole('button', { name: 'Отметить продлённым' }));
    fireEvent.click(screen.getByRole('button', { name: 'Отметить' }));

    await waitFor(() => {
      expect(onUpdatePolicyRenewed).toHaveBeenCalledWith('policy-1', true);
    });
  });

  it('returns renewed policy to active list only after confirmation', async () => {
    const onUpdatePolicyRenewed = vi.fn().mockResolvedValue(undefined);
    setup({
      onUpdatePolicyRenewed,
      sortedPolicies: [buildPolicy({ isRenewed: true })],
    });

    fireEvent.click(screen.getByLabelText('Показать продлённые'));
    fireEvent.click(screen.getByRole('button', { name: 'Вернуть в активные' }));
    fireEvent.click(screen.getByRole('button', { name: 'Вернуть' }));

    await waitFor(() => {
      expect(onUpdatePolicyRenewed).toHaveBeenCalledWith('policy-1', false);
    });
  });

  it('shows empty fallback when deal has no policies', () => {
    setup({ sortedPolicies: [] });
    expect(screen.getByText('Для сделки пока нет полисов.')).toBeInTheDocument();
  });

  it('shows a restored draft even when the upload panel is collapsed', () => {
    const openDraft = vi.fn();
    setup({
      onUploadAndRecognizePolicyFiles: vi.fn(),
      recognitionProgress: {
        stage: 'completed',
        since: Date.now(),
        requiresReview: true,
        reviewReason: 'timeout',
        openDraft,
      },
    });
    expect(screen.getByText('Черновик требует ручной проверки')).toBeVisible();
    expect(screen.getByText('Истекло время ожидания ответа ИИ.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Открыть черновик' }));
    expect(openDraft).toHaveBeenCalledOnce();
  });

  it('uploads policy files from the policies tab for automatic recognition', async () => {
    const onUploadAndRecognizePolicyFiles = vi.fn().mockResolvedValue(undefined);
    const { container } = setup({ onUploadAndRecognizePolicyFiles });
    const input = container.querySelector('input[type="file"]');
    const file = new File(['policy'], 'policy.pdf', { type: 'application/pdf' });

    expect(screen.getByText('Файлы полиса')).toBeInTheDocument();
    expect(input).not.toBeNull();

    fireEvent.change(input!, {
      target: { files: [file] },
    });

    await waitFor(() => {
      expect(onUploadAndRecognizePolicyFiles).toHaveBeenCalledWith([file]);
    });
  });

  it('marks payment as paid only after date selection and confirmation', async () => {
    const onMarkPaymentPaid = vi.fn().mockResolvedValue(undefined);

    setup({
      onMarkPaymentPaid,
      relatedPayments: [
        buildPayment({
          id: 'payment-to-mark',
          scheduledDate: '2025-02-28',
          actualDate: null,
        }),
      ],
    });

    fireEvent.click(screen.getByRole('button', { name: 'Проставить оплату' }));
    fireEvent.change(screen.getByLabelText('Дата оплаты'), {
      target: { value: '2026-05-12' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Продолжить' }));
    fireEvent.click(screen.getByRole('button', { name: 'Проставить дату' }));

    await waitFor(() => {
      expect(onMarkPaymentPaid).toHaveBeenCalledWith('payment-to-mark', '2026-05-12');
    });
  });

  it('does not offer direct financial record settlement even when a callback is supplied', async () => {
    const onMarkFinancialRecordPaid = vi.fn().mockResolvedValue(undefined);

    setup({
      onMarkFinancialRecordPaid,
      relatedPayments: [
        buildPayment({
          id: 'payment-with-record',
          scheduledDate: '2025-02-28',
          actualDate: '2025-02-28',
          financialRecords: [
            {
              id: 'record-to-mark',
              paymentId: 'payment-with-record',
              amount: '0',
              recordType: 'Доход',
              note: 'Комиссия',
              date: null,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          ],
        }),
      ],
    });

    expect(screen.queryByRole('button', { name: 'Проставить оплату' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Дата оплаты')).not.toBeInTheDocument();
    expect(onMarkFinancialRecordPaid).not.toHaveBeenCalled();
  });

  it('hides financial record quick actions for records in statements', () => {
    setup({
      relatedPayments: [
        buildPayment({
          id: 'payment-with-statement-record',
          actualDate: '2025-02-28',
          financialRecords: [
            {
              id: 'record-in-statement',
              paymentId: 'payment-with-statement-record',
              statementId: 'statement-1',
              amount: '15',
              recordType: 'Доход',
              note: 'Ведомость',
              date: null,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            },
          ],
        }),
      ],
    });

    expect(screen.queryByRole('button', { name: 'Удалить запись' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Проставить оплату' })).toBeNull();
  });
});
