import React from 'react';
import type { ComponentProps } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { fetchInsuranceTypes } from '../../../api';
import { AddPolicyForm } from '../AddPolicyForm';
import type { PolicyFormValues } from '../addPolicy/types';

vi.mock('../../../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../api')>();
  return {
    ...actual,
    fetchInsuranceCompanies: vi.fn().mockResolvedValue([]),
    fetchInsuranceTypes: vi.fn().mockResolvedValue([]),
    fetchVehicleBrands: vi.fn().mockResolvedValue([]),
    fetchVehicleModels: vi.fn().mockResolvedValue([]),
  };
});

const buildInitialValues = (payments: PolicyFormValues['payments']): PolicyFormValues => ({
  number: 'POL-001',
  insuranceCompanyId: 'company-1',
  insuranceTypeId: 'type-1',
  isVehicle: false,
  startDate: '2026-01-13',
  endDate: '2027-01-12',
  payments,
});

const renderForm = (
  initialValues: PolicyFormValues,
  overrides?: Partial<ComponentProps<typeof AddPolicyForm>>,
) =>
  render(
    <AddPolicyForm
      onSubmit={vi.fn().mockResolvedValue(undefined)}
      onCancel={vi.fn()}
      salesChannels={[]}
      initialValues={initialValues}
      clients={[]}
      onRequestAddClient={vi.fn()}
      isEditing
      {...overrides}
    />,
  );

describe('AddPolicyForm', () => {
  it('preserves edits on repeated snapshots and leaves unrecognized dates blank', () => {
    const draft = {
      ...buildInitialValues([{ amount: '100', scheduledDate: '', incomes: [], expenses: [] }]),
      endDate: '',
    };
    const form = () => (
      <AddPolicyForm
        initialValues={draft}
        fieldIssues={['policy.end_date', 'payments.0.payment_date']}
        clients={[]}
        salesChannels={[]}
        onCancel={vi.fn()}
        onSubmit={vi.fn()}
        onRequestAddClient={vi.fn()}
      />
    );
    const { rerender, container } = render(form());
    fireEvent.change(screen.getByLabelText(/Номер полиса/), { target: { value: 'EDIT' } });
    rerender(form());
    expect(screen.getByLabelText(/Номер полиса/)).toHaveValue('EDIT');
    fireEvent.click(screen.getByRole('button', { name: 'Платежи и сроки' }));
    const [start, end] = container.querySelectorAll('input[type=date]');
    expect(end).toHaveValue('');
    fireEvent.change(start, { target: { value: '2027-01-02' } });
    expect(end).toHaveValue('');
    expect(screen.getByText('Заполните вручную')).toBeVisible();
    expect(screen.getByText(/Плановая дата не распознана/)).toBeVisible();
  });

  it('highlights missing policy and payment fields until filled', async () => {
    renderForm(
      {
        ...buildInitialValues([{ amount: '', scheduledDate: '', incomes: [], expenses: [] }]),
        number: '',
      },
      {
        isEditing: false,
        fieldIssues: ['policy.policy_number', 'payments.0.amount', 'payments.0.payment_date'],
      },
    );
    const number = screen.getByLabelText(/Номер полиса/);
    expect(screen.getByText('Заполните вручную')).toBeVisible();
    fireEvent.change(number, { target: { value: 'ABC' } });
    expect(screen.queryByText('Заполните вручную')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Платежи и сроки' }));
    expect(await screen.findByText(/Плановая дата не распознана/)).toBeVisible();
    expect(screen.getByText(/Укажите сумму больше нуля/)).toBeVisible();
  });

  it('saves a recognized draft without requiring a manual review checkbox', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    renderForm(
      buildInitialValues([
        { amount: '10000', scheduledDate: '2026-01-13', incomes: [], expenses: [] },
      ]),
      { isEditing: false, onSubmit },
    );
    expect(screen.queryByText('Данные сверены с полисом')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Контрагенты и финансы' }));
    const save = screen.getByRole('button', { name: 'Сохранить полис' });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
  });

  it('displays legacy record dates without submitting them while retaining premium payment date', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    renderForm(
      buildInitialValues([
        {
          amount: '10000',
          scheduledDate: '2026-05-01',
          actualDate: '2026-05-02',
          incomes: [{ id: 'legacy-income', amount: '100', date: '2026-05-15' }],
          expenses: [{ id: 'legacy-expense', amount: '50', date: '2026-05-16' }],
        },
      ]),
      { onSubmit },
    );

    fireEvent.click(screen.getByRole('button', { name: 'Контрагенты и финансы' }));
    expect(await screen.findByText('15.05.2026')).toBeInTheDocument();
    expect(screen.getByText('16.05.2026')).toBeInTheDocument();
    expect(screen.getAllByText('Оплата отмечается через ведомости')).toHaveLength(2);
    expect(screen.getByTestId('incomes-record-date-accent').querySelector('input')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить полис' }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    const payment = onSubmit.mock.calls[0][0].payments[0];
    expect(payment.actualDate).toBe('2026-05-02');
    expect(payment.incomes[0]).toMatchObject({ id: 'legacy-income', amount: '100' });
    expect(payment.incomes[0]).not.toHaveProperty('date');
    expect(payment.expenses[0]).not.toHaveProperty('date');
  });

  const channels = [
    { id: 'grisha', name: 'Гриша. Сбер', createdAt: '', updatedAt: '' },
    { id: 'foreign', name: 'Чужой полис', createdAt: '', updatedAt: '' },
  ];

  it('suppresses foreign policy defaults and preserves manually entered income across source changes', async () => {
    renderForm(
      buildInitialValues([
        {
          amount: '10000',
          incomes: [{ amount: '0', note: 'Комиссионное вознаграждение', autoDefault: true }],
          expenses: [{ amount: '1', note: 'Расход исполнителю Иван', autoDefault: true }],
        },
      ]),
      { isEditing: false, salesChannels: channels, executorName: 'Иван' },
    );
    fireEvent.change(await screen.findByLabelText('Канал продаж'), {
      target: { value: 'foreign' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Контрагенты и финансы' }));
    expect(screen.queryByText('Доход #1')).not.toBeInTheDocument();
    expect(screen.queryByText('Расход #1')).not.toBeInTheDocument();
    const card = screen.getByTestId('policy-finance-payment-card');
    fireEvent.click(within(card).getByRole('button', { name: 'Добавить доход' }));
    fireEvent.change(within(card).getByRole('spinbutton'), { target: { value: '200' } });
    fireEvent.click(screen.getByRole('button', { name: 'Полис' }));
    fireEvent.change(screen.getByLabelText('Канал продаж'), { target: { value: 'grisha' } });
    fireEvent.change(screen.getByLabelText('Канал продаж'), { target: { value: 'foreign' } });
    fireEvent.click(screen.getByRole('button', { name: 'Контрагенты и финансы' }));
    expect(screen.getByDisplayValue('200')).toBeInTheDocument();
    expect(screen.queryByText('Расход #1')).not.toBeInTheDocument();
  });

  it('creates one PKV and inherits the premium date until its own date is edited', async () => {
    renderForm(
      {
        ...buildInitialValues([{ amount: '10000', incomes: [], expenses: [] }]),
        salesChannelId: 'grisha',
      },
      {
        isEditing: false,
        salesChannels: channels,
        initialInsuranceTypeName: 'ОСАГО',
        executorName: 'Иван',
      },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Платежи и сроки' }));
    const cards = await screen.findAllByTestId('policy-payment-card');
    expect(cards).toHaveLength(2);
    const primaryDate = cards[0].querySelector(
      '[data-payment-field="scheduled-date"]',
    ) as HTMLInputElement;
    fireEvent.change(primaryDate, { target: { value: '2026-12-01' } });
    fireEvent.click(within(cards[1]).getByRole('button', { name: 'Развернуть' }));
    const pkvDate = cards[1].querySelector(
      '[data-payment-field="scheduled-date"]',
    ) as HTMLInputElement;
    expect(pkvDate.value).toBe('2026-12-01');
    fireEvent.change(pkvDate, { target: { value: '2026-12-15' } });
    fireEvent.click(within(cards[0]).getByRole('button', { name: 'Развернуть' }));
    fireEvent.change(cards[0].querySelector('[data-payment-field="scheduled-date"]')!, {
      target: { value: '2026-12-02' },
    });
    fireEvent.click(within(cards[1]).getByRole('button', { name: 'Развернуть' }));
    expect(
      (cards[1].querySelector('[data-payment-field="scheduled-date"]') as HTMLInputElement).value,
    ).toBe('2026-12-15');
    expect(cards[1].querySelector('[data-payment-field="amount"]')).toHaveAttribute('readonly');
    expect(cards[1].querySelector('[data-payment-field="actual-date"]')).toBeDisabled();
  });

  it('preserves changed new PKV and explains invalid conditions before saving', async () => {
    renderForm(
      {
        ...buildInitialValues([{ amount: '10000', incomes: [], expenses: [] }]),
        salesChannelId: 'grisha',
      },
      {
        isEditing: false,
        salesChannels: channels,
        initialInsuranceTypeName: 'ОСАГО',
        executorName: 'Иван',
      },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Контрагенты и финансы' }));
    const cards = await screen.findAllByTestId('policy-finance-payment-card');
    fireEvent.click(within(cards[1]).getByRole('button', { name: 'Развернуть' }));
    fireEvent.change(within(cards[1]).getAllByRole('spinbutton')[0], { target: { value: '1200' } });
    fireEvent.click(screen.getByRole('button', { name: 'Полис' }));
    fireEvent.change(screen.getByLabelText('Канал продаж'), { target: { value: 'foreign' } });
    expect(await screen.findByText(/ПКВ доступно только/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Контрагенты и финансы' }));
    expect(screen.getByDisplayValue('1200')).toBeInTheDocument();
  });

  it('does not add PKV or change financial rows while editing an existing policy', async () => {
    renderForm(
      {
        ...buildInitialValues([
          {
            id: 'payment-1',
            amount: '10000',
            incomes: [{ amount: '300', note: 'Сохранённый доход' }],
            expenses: [],
          },
        ]),
        salesChannelId: 'grisha',
      },
      {
        salesChannels: channels,
        initialInsuranceTypeName: 'ОСАГО',
        executorName: 'Иван',
      },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Контрагенты и финансы' }));
    expect(await screen.findAllByTestId('policy-finance-payment-card')).toHaveLength(1);
    expect(screen.getByDisplayValue('Сохранённый доход')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('Расход исполнителю Иван')).not.toBeInTheDocument();
  });

  it('uses the deal referrer for recognized payments without losing or duplicating expenses', async () => {
    const expense = { amount: '250', note: 'Расход контрагенту Иванов' };
    renderForm(
      {
        ...buildInitialValues([
          {
            amount: '1000',
            incomes: [],
            expenses: [expense, { amount: '10', note: 'Другой расход' }],
          },
          { amount: '2000', incomes: [], expenses: [] },
        ]),
        counterparty: 'Страхователь из документа',
      },
      { isEditing: false, defaultCounterparty: 'Иванов' },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Контрагенты и финансы' }));
    expect(await screen.findByDisplayValue('Иванов')).toBeInTheDocument();
    const cards = await screen.findAllByTestId('policy-finance-payment-card');
    expect(within(cards[0]).getAllByDisplayValue('Расход контрагенту Иванов')).toHaveLength(1);
    expect(within(cards[0]).getByDisplayValue('250')).toBeInTheDocument();
    expect(within(cards[0]).getByDisplayValue('Другой расход')).toBeInTheDocument();
    fireEvent.click(within(cards[1]).getByRole('button', { name: 'Развернуть' }));
    expect(within(cards[1]).getAllByDisplayValue('Расход контрагенту Иванов')).toHaveLength(1);
  });

  it('preserves historical counterparty and expenses when editing despite a new default', async () => {
    renderForm(
      {
        ...buildInitialValues([
          {
            amount: '1000',
            incomes: [],
            expenses: [{ amount: '300', note: 'Расход контрагенту Старый' }],
          },
        ]),
        counterparty: 'Старый',
      },
      { defaultCounterparty: 'Новый' },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Контрагенты и финансы' }));
    expect(await screen.findByDisplayValue('Старый')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Расход контрагенту Старый')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('Расход контрагенту Новый')).not.toBeInTheDocument();
  });

  it('keeps actual date and current step when edit form rerenders from dirty state', async () => {
    const DirtyRerenderHarness = () => {
      const [isDirty, setIsDirty] = React.useState(false);

      return (
        <div data-testid={isDirty ? 'dirty-yes' : 'dirty-no'}>
          <AddPolicyForm
            onSubmit={vi.fn().mockResolvedValue(undefined)}
            onCancel={vi.fn()}
            salesChannels={[]}
            initialValues={buildInitialValues([
              {
                amount: '16859.00',
                description: '',
                scheduledDate: '2026-04-18',
                actualDate: '',
                incomes: [],
                expenses: [],
              },
            ])}
            clients={[]}
            onRequestAddClient={vi.fn()}
            isEditing
            onDirtyChange={setIsDirty}
          />
        </div>
      );
    };

    render(<DirtyRerenderHarness />);

    fireEvent.click(screen.getByRole('button', { name: 'Платежи и сроки' }));

    const paymentCard = await screen.findByTestId('policy-payment-card');
    const actualDateInput = paymentCard.querySelector(
      '[data-payment-field="actual-date"]',
    ) as HTMLInputElement;

    fireEvent.change(actualDateInput, { target: { value: '2026-04-08' } });

    await waitFor(() => {
      expect(screen.getByTestId('dirty-yes')).toBeInTheDocument();
    });
    expect(screen.getByTestId('policy-payment-card')).toBeInTheDocument();
    expect(actualDateInput.value).toBe('2026-04-08');
    expect(screen.getByTestId('policy-form-dirty-badge')).toBeInTheDocument();
  });

  it('renders a constrained body, shows mini index for long lists, and sorts payments by scheduled date', async () => {
    renderForm(
      buildInitialValues([
        {
          amount: '16859.00',
          description: '',
          scheduledDate: '2026-10-10',
          actualDate: '',
          incomes: [],
          expenses: [],
        },
        {
          amount: '16859.00',
          description: '',
          scheduledDate: '2026-04-13',
          actualDate: '',
          incomes: [],
          expenses: [],
        },
        {
          amount: '16859.00',
          description: '',
          scheduledDate: '2026-01-13',
          actualDate: '',
          incomes: [],
          expenses: [],
        },
        {
          amount: '16859.00',
          description: '',
          scheduledDate: '2026-07-12',
          actualDate: '',
          incomes: [],
          expenses: [],
        },
      ]),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Платежи и сроки' }));

    const formBody = screen.getByTestId('policy-form-body');
    const formFooter = screen.getByTestId('policy-form-footer');
    expect(formBody.className).toContain('overflow-y-auto');
    expect(formFooter.className).toContain('border-t');
    expect(
      screen.queryByText('Плановые даты идут по порядку, чтобы график было проще проверить.'),
    ).not.toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getAllByTestId('policy-payment-card')).toHaveLength(4);
    });
    expect(screen.getByTestId('policy-payment-mini-index')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('policy-payment-index-2'));
    expect(screen.getByTestId('policy-payment-index-2')).toHaveAttribute('aria-pressed', 'true');

    const paymentCards = within(screen.getByTestId('policy-payment-list')).getAllByTestId(
      'policy-payment-card',
    );
    expect(within(paymentCards[0]).getByTestId('policy-payment-expand-toggle').className).toContain(
      'w-full',
    );
    fireEvent.click(within(paymentCards[0]).getByRole('button', { name: 'Развернуть' }));
    await waitFor(() => {
      expect(
        within(paymentCards[0]).getByTestId('policy-payment-amount-accent'),
      ).toBeInTheDocument();
    });
    expect(
      within(paymentCards[0]).getByTestId('policy-payment-scheduled-date-accent'),
    ).toBeInTheDocument();
    expect(
      within(paymentCards[0]).getByTestId('policy-payment-actual-date-accent'),
    ).toBeInTheDocument();
    expect(
      within(paymentCards[1]).queryByTestId('policy-payment-amount-accent'),
    ).not.toBeInTheDocument();

    fireEvent.click(within(paymentCards[2]).getByRole('button', { name: 'Развернуть' }));
    await waitFor(() => {
      expect(
        within(paymentCards[2]).getByTestId('policy-payment-amount-accent'),
      ).toBeInTheDocument();
    });
    expect(
      within(paymentCards[0]).queryByTestId('policy-payment-amount-accent'),
    ).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { expanded: true })).toHaveLength(1);
    const scheduledDates = paymentCards.map((card) => {
      const toggleButton = within(card).getByTestId('policy-payment-expand-toggle');
      if (toggleButton.getAttribute('aria-expanded') !== 'true') {
        fireEvent.click(toggleButton);
      }
      const input = card.querySelector('[data-payment-field="scheduled-date"]') as HTMLInputElement;
      return input.value;
    });

    expect(scheduledDates).toEqual(['2026-01-13', '2026-04-13', '2026-07-12', '2026-10-10']);
  });

  it('shows CASCO parameters and submits tri-state values for CASCO policies', async () => {
    vi.mocked(fetchInsuranceTypes).mockResolvedValueOnce([
      {
        id: 'type-1',
        name: 'Каско',
        createdAt: '2026-01-01',
        updatedAt: '2026-01-01',
      },
    ]);
    const onSubmit = vi.fn().mockResolvedValue(undefined);

    renderForm(
      {
        ...buildInitialValues([
          {
            amount: '1000',
            description: '',
            scheduledDate: '2026-01-13',
            actualDate: '',
            incomes: [],
            expenses: [],
          },
        ]),
        deductible: 0,
        officialDealer: null,
        gap: null,
      },
      { onSubmit },
    );

    const deductibleInput = await screen.findByLabelText('Франшиза, ₽');
    fireEvent.change(deductibleInput, { target: { value: '15000' } });
    fireEvent.change(screen.getByLabelText('Официальный дилер'), {
      target: { value: 'true' },
    });
    fireEvent.change(screen.getByLabelText('Риск GAP'), { target: { value: 'false' } });

    fireEvent.click(screen.getByRole('button', { name: 'Далее' }));
    fireEvent.click(screen.getByRole('button', { name: 'Далее' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить полис' }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          deductible: 15000,
          officialDealer: true,
          gap: false,
        }),
      );
    });
  });

  it('computes the first payment warning using the earliest scheduled date instead of raw array order', async () => {
    renderForm(
      buildInitialValues([
        {
          amount: '16859.00',
          description: '',
          scheduledDate: '2026-10-10',
          actualDate: '',
          incomes: [],
          expenses: [],
        },
        {
          amount: '16859.00',
          description: '',
          scheduledDate: '2026-01-13',
          actualDate: '',
          incomes: [],
          expenses: [],
        },
      ]),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Платежи и сроки' }));

    await waitFor(() => {
      expect(screen.getAllByTestId('policy-payment-card')).toHaveLength(2);
    });

    expect(
      screen.queryByText(
        'Дата первого платежа не совпадает с началом полиса. Проверьте расписание.',
      ),
    ).not.toBeInTheDocument();
  });

  it('keeps finance step in chronological order and allows only one expanded payment at a time', async () => {
    renderForm(
      buildInitialValues([
        {
          amount: '16859.00',
          description: 'Октябрь',
          scheduledDate: '2026-10-10',
          actualDate: '',
          incomes: [],
          expenses: [],
        },
        {
          amount: '16859.00',
          description: 'Январь',
          scheduledDate: '2026-01-13',
          actualDate: '',
          incomes: [],
          expenses: [],
        },
        {
          amount: '16859.00',
          description: 'Апрель',
          scheduledDate: '2026-04-13',
          actualDate: '',
          incomes: [{ amount: '2500', date: '2026-04-14', note: 'Комиссия' }],
          expenses: [{ amount: '500', date: '2026-04-15', note: 'Списание' }],
        },
        {
          amount: '16859.00',
          description: 'Июль',
          scheduledDate: '2026-07-12',
          actualDate: '',
          incomes: [],
          expenses: [],
        },
      ]),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Контрагенты и финансы' }));

    const financeCards = await waitFor(() => screen.getAllByTestId('policy-finance-payment-card'));
    const financeText = financeCards.map((card) => card.textContent ?? '');

    expect(financeText[0]).toContain('Январь');
    expect(financeText[1]).toContain('Апрель');
    expect(financeText[2]).toContain('Июль');
    expect(financeText[3]).toContain('Октябрь');
    expect(screen.getByTestId('policy-finance-payment-mini-index')).toBeInTheDocument();
    expect(screen.getByTestId('policy-finance-payment-list').className).toContain(
      'overflow-y-auto',
    );
    expect(screen.getAllByTestId('policy-finance-payment-expand-toggle')[0].className).toContain(
      'w-full',
    );
    expect(screen.getAllByTestId('policy-finance-payment-amount-chip')[0]).toBeInTheDocument();
    expect(screen.getAllByTestId('policy-finance-payment-scheduled-chip')[0]).toBeInTheDocument();
    expect(screen.getAllByTestId('policy-finance-payment-actual-chip')[0]).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('policy-finance-payment-index-3'));
    expect(screen.getByTestId('policy-finance-payment-index-3')).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    const expandButtons = screen.getAllByRole('button', { name: 'Развернуть' });
    fireEvent.click(expandButtons[2]);
    expect(
      screen.getByText('Добавьте доход, чтобы привязать поступление к этому платежу.'),
    ).toBeInTheDocument();
    expect(screen.getByTestId('policy-finance-payment-index-3')).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    fireEvent.click(screen.getAllByRole('button', { name: 'Развернуть' })[0]);

    expect(
      screen.getByText('Добавьте доход, чтобы привязать поступление к этому платежу.'),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('button', { expanded: true })).toHaveLength(1);

    fireEvent.click(within(financeCards[1]).getByRole('button', { name: 'Развернуть' }));
    await waitFor(() => {
      expect(screen.getAllByTestId('incomes-record-amount-accent')[0]).toBeInTheDocument();
    });
    expect(screen.getAllByTestId('incomes-record-date-accent')[0]).toBeInTheDocument();
    expect(screen.getAllByTestId('expenses-record-amount-accent')[0]).toBeInTheDocument();
    expect(screen.getAllByTestId('expenses-record-date-accent')[0]).toBeInTheDocument();
  });

  it('keeps the same expanded payment when switching from payments to finance step', async () => {
    renderForm(
      buildInitialValues([
        {
          amount: '16859.00',
          description: 'Январь',
          scheduledDate: '2026-01-13',
          actualDate: '',
          incomes: [],
          expenses: [],
        },
        {
          amount: '16859.00',
          description: 'Апрель',
          scheduledDate: '2026-04-13',
          actualDate: '',
          incomes: [{ amount: '2500', date: '2026-04-14', note: 'Комиссия' }],
          expenses: [],
        },
      ]),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Платежи и сроки' }));
    const paymentCards = await waitFor(() => screen.getAllByTestId('policy-payment-card'));
    fireEvent.click(within(paymentCards[1]).getByRole('button', { name: 'Развернуть' }));

    await waitFor(() => {
      expect(
        within(paymentCards[1]).getByTestId('policy-payment-amount-accent'),
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Контрагенты и финансы' }));

    const financeCards = await waitFor(() => screen.getAllByTestId('policy-finance-payment-card'));
    expect(within(financeCards[1]).getByRole('button', { name: 'Свернуть' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(screen.getAllByTestId('incomes-record-amount-accent')[0]).toBeInTheDocument();
  });

  it('does not auto-add counterparty expense and adds it only by button without duplicates', async () => {
    renderForm(
      buildInitialValues([
        {
          amount: '16859.00',
          description: 'Январь',
          scheduledDate: '2026-01-13',
          actualDate: '',
          incomes: [],
          expenses: [],
        },
      ]),
      { isEditing: false, initialValues: undefined },
    );

    fireEvent.click(screen.getByRole('button', { name: 'Контрагенты и финансы' }));

    const counterpartyInput = await screen.findByPlaceholderText('Контрагент / организация');
    fireEvent.change(counterpartyInput, { target: { value: 'СпецКонтрагент' } });
    const counterpartyCard = counterpartyInput.closest('div.app-panel-muted');
    expect(counterpartyCard).not.toBeNull();

    expect(
      screen.getByText('Добавьте расход, чтобы контролировать связанные списания.'),
    ).toBeInTheDocument();
    expect(screen.queryByDisplayValue('Расход контрагенту СпецКонтрагент')).not.toBeInTheDocument();

    fireEvent.click(
      within(counterpartyCard as HTMLElement).getByRole('button', { name: '+ Расход' }),
    );

    const expenseNotes = await screen.findAllByDisplayValue('Расход контрагенту СпецКонтрагент');
    expect(expenseNotes).toHaveLength(1);

    fireEvent.click(
      within(counterpartyCard as HTMLElement).getByRole('button', { name: '+ Расход' }),
    );
    expect(screen.getAllByDisplayValue('Расход контрагенту СпецКонтрагент')).toHaveLength(1);
  });

  it('auto-adds executor expense in create form drafts, including newly added payments', async () => {
    renderForm(
      buildInitialValues([
        {
          amount: '16859.00',
          description: '',
          scheduledDate: '2026-01-13',
          actualDate: '',
          incomes: [],
          expenses: [],
        },
      ]),
      {
        isEditing: false,
        initialValues: undefined,
        executorName: 'Alisa',
      },
    );

    fireEvent.click(screen.getByRole('button', { name: 'Контрагенты и финансы' }));
    expect(await screen.findByDisplayValue('Расход исполнителю Alisa')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Платежи и сроки' }));
    fireEvent.click(screen.getByRole('button', { name: 'Добавить платёж' }));

    fireEvent.click(screen.getByRole('button', { name: 'Контрагенты и финансы' }));
    const financeCards = await screen.findAllByTestId('policy-finance-payment-card');
    fireEvent.click(within(financeCards[1]).getByRole('button', { name: 'Развернуть' }));

    expect(await screen.findByDisplayValue('Расход исполнителю Alisa')).toBeInTheDocument();
  });

  it('auto-adds counterparty and executor expenses together in create form drafts', async () => {
    renderForm(
      buildInitialValues([
        {
          amount: '16859.00',
          description: '',
          scheduledDate: '2026-01-13',
          actualDate: '',
          incomes: [],
          expenses: [],
        },
      ]),
      {
        isEditing: false,
        initialValues: undefined,
        executorName: 'Alisa',
        defaultCounterparty: 'ООО Ромашка',
      },
    );

    fireEvent.click(screen.getByRole('button', { name: 'Контрагенты и финансы' }));

    expect(await screen.findByDisplayValue('Расход контрагенту ООО Ромашка')).toBeInTheDocument();
    expect(await screen.findByDisplayValue('Расход исполнителю Alisa')).toBeInTheDocument();
  });

  it('auto-adds only counterparty expense when no executor is provided', async () => {
    renderForm(
      buildInitialValues([
        {
          amount: '16859.00',
          description: '',
          scheduledDate: '2026-01-13',
          actualDate: '',
          incomes: [],
          expenses: [],
        },
      ]),
      {
        isEditing: false,
        initialValues: undefined,
        defaultCounterparty: 'ООО Ромашка',
      },
    );

    fireEvent.click(screen.getByRole('button', { name: 'Контрагенты и финансы' }));

    expect(await screen.findByDisplayValue('Расход контрагенту ООО Ромашка')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('Расход исполнителю Alisa')).not.toBeInTheDocument();
  });

  it('auto-adds counterparty and executor expenses to newly added payments in create mode', async () => {
    renderForm(
      buildInitialValues([
        {
          amount: '16859.00',
          description: '',
          scheduledDate: '2026-01-13',
          actualDate: '',
          incomes: [],
          expenses: [],
        },
      ]),
      {
        isEditing: false,
        initialValues: undefined,
        executorName: 'Alisa',
        defaultCounterparty: 'ООО Ромашка',
      },
    );

    fireEvent.click(screen.getByRole('button', { name: 'Платежи и сроки' }));
    fireEvent.click(screen.getByRole('button', { name: 'Добавить платёж' }));

    fireEvent.click(screen.getByRole('button', { name: 'Контрагенты и финансы' }));
    const financeCards = await screen.findAllByTestId('policy-finance-payment-card');
    expect(
      within(financeCards[0]).getByDisplayValue('Расход контрагенту ООО Ромашка'),
    ).toBeInTheDocument();
    expect(
      within(financeCards[0]).getByDisplayValue('Расход исполнителю Alisa'),
    ).toBeInTheDocument();

    fireEvent.click(within(financeCards[1]).getByRole('button', { name: 'Развернуть' }));

    expect(
      within(financeCards[1]).getByDisplayValue('Расход контрагенту ООО Ромашка'),
    ).toBeInTheDocument();
    expect(
      within(financeCards[1]).getByDisplayValue('Расход исполнителю Alisa'),
    ).toBeInTheDocument();
  });

  it('auto-adds executor expense in create form prefill drafts without touching edit form behavior', async () => {
    renderForm(
      buildInitialValues([
        {
          amount: '16859.00',
          description: 'Январь',
          scheduledDate: '2026-01-13',
          actualDate: '',
          incomes: [],
          expenses: [],
        },
      ]),
      {
        isEditing: false,
        executorName: 'Alisa',
      },
    );

    fireEvent.click(screen.getByRole('button', { name: 'Контрагенты и финансы' }));
    expect(await screen.findByDisplayValue('Расход исполнителю Alisa')).toBeInTheDocument();
  });

  it('adds executor expense to all current payments by button in edit form without implicit backfill on open', async () => {
    renderForm(
      buildInitialValues([
        {
          amount: '16859.00',
          description: 'Январь',
          scheduledDate: '2026-01-13',
          actualDate: '',
          incomes: [],
          expenses: [],
        },
        {
          amount: '16859.00',
          description: 'Апрель',
          scheduledDate: '2026-04-13',
          actualDate: '',
          incomes: [],
          expenses: [],
        },
      ]),
      { executorName: 'Alisa' },
    );

    fireEvent.click(screen.getByRole('button', { name: 'Контрагенты и финансы' }));
    expect(screen.queryByDisplayValue('Расход исполнителю Alisa')).not.toBeInTheDocument();

    const executorInput = screen.getByDisplayValue('Alisa');
    const executorCard = executorInput.closest('div.app-panel-muted');
    expect(executorCard).not.toBeNull();

    fireEvent.click(within(executorCard as HTMLElement).getByRole('button', { name: '+ Расход' }));

    expect(await screen.findByDisplayValue('Расход исполнителю Alisa')).toBeInTheDocument();

    const financeCards = await screen.findAllByTestId('policy-finance-payment-card');
    fireEvent.click(within(financeCards[1]).getByRole('button', { name: 'Развернуть' }));
    expect(await screen.findByDisplayValue('Расход исполнителю Alisa')).toBeInTheDocument();
  });

  it('shows inline payment errors, allows early actual dates, and reports dirty state', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const onDirtyChange = vi.fn();

    renderForm(
      buildInitialValues([
        {
          amount: '0',
          description: '',
          scheduledDate: '2028-02-01',
          actualDate: '2028-01-01',
          incomes: [],
          expenses: [],
        },
      ]),
      { onSubmit, onDirtyChange },
    );

    fireEvent.click(screen.getByRole('button', { name: 'Платежи и сроки' }));

    await waitFor(() => {
      expect(screen.getByTestId('policy-payment-issues')).toBeInTheDocument();
    });
    expect(screen.getByTestId('policy-payment-issues')).toHaveTextContent(
      'Укажите сумму больше нуля.',
    );
    expect(screen.getByTestId('policy-payment-issues')).not.toHaveTextContent(
      'Фактическая дата не может быть раньше плановой.',
    );
    expect(screen.getByTestId('policy-payment-issues')).not.toHaveTextContent(
      'Добавьте комментарий, чтобы проще различать платежи в длинном графике.',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Контрагенты и финансы' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить полис' }));

    expect(onSubmit).not.toHaveBeenCalled();
    expect(
      screen.getByText('Исправьте ошибки в платежах перед сохранением полиса.'),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Платежи и сроки' }));
    fireEvent.change(screen.getByDisplayValue('0'), { target: { value: '15000' } });

    await waitFor(() => {
      expect(screen.getByTestId('policy-form-dirty-badge')).toBeInTheDocument();
    });
    expect(onDirtyChange).toHaveBeenCalledWith(true);
  });

  it('allows saving with an early actual date and no comment warnings', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);

    renderForm(
      buildInitialValues([
        {
          amount: '16859.00',
          description: '',
          scheduledDate: '2026-04-27',
          actualDate: '2026-04-04',
          incomes: [],
          expenses: [],
        },
      ]),
      { onSubmit },
    );

    fireEvent.click(screen.getByRole('button', { name: 'Платежи и сроки' }));

    await waitFor(() => {
      expect(screen.getByTestId('policy-payment-card')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('policy-payment-issues')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Контрагенты и финансы' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить полис' }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
  });

  it('shows the duplicate policy number message returned by saving', async () => {
    const onSubmit = vi
      .fn()
      .mockRejectedValue(new Error('Этот номер полиса уже существует. Укажите другой номер.'));

    renderForm(
      buildInitialValues([
        {
          amount: '16859.00',
          description: '',
          scheduledDate: '2026-04-27',
          actualDate: '2026-04-04',
          incomes: [],
          expenses: [],
        },
      ]),
      { onSubmit },
    );

    fireEvent.click(screen.getByRole('button', { name: 'Контрагенты и финансы' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить полис' }));

    expect(
      await screen.findByText('Этот номер полиса уже существует. Укажите другой номер.'),
    ).toBeInTheDocument();
  });

  it('allows saving when there are only warnings', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);

    renderForm(
      buildInitialValues([
        {
          amount: '16859.00',
          description: '',
          scheduledDate: '2026-01-13',
          actualDate: '',
          incomes: [],
          expenses: [],
        },
        {
          amount: '16859.00',
          description: '',
          scheduledDate: '2026-01-13',
          actualDate: '',
          incomes: [],
          expenses: [],
        },
      ]),
      { onSubmit },
    );

    fireEvent.click(screen.getByRole('button', { name: 'Контрагенты и финансы' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить полис' }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
  });

  it('does not render renewal relation selector in edit mode', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);

    render(
      <AddPolicyForm
        onSubmit={onSubmit}
        onCancel={vi.fn()}
        salesChannels={[]}
        initialValues={{
          ...buildInitialValues([
            {
              amount: '1000',
              description: '',
              scheduledDate: '2026-01-13',
              actualDate: '',
              incomes: [],
              expenses: [],
            },
          ]),
        }}
        isEditing
        clients={[]}
        onRequestAddClient={vi.fn()}
      />,
    );

    expect(screen.queryByLabelText('Продлевает полис')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Далее' }));
    fireEvent.click(screen.getByRole('button', { name: 'Далее' }));
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить полис' }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.not.objectContaining({
          renewsPolicyId: expect.anything(),
          renewedById: expect.anything(),
        }),
      );
    });
  });
});
