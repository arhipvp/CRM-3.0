import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { Deal } from '../../../../types';
import { DealsList } from '../DealsList';
import type { DealsListProps } from '../dealsListTypes';

const createDeal = (overrides: Partial<Deal> = {}): Deal => ({
  id: 'deal-1',
  title: 'Deal 1',
  clientId: 'client-1',
  status: 'open',
  createdAt: '2026-01-01T00:00:00Z',
  quotes: [],
  documents: [],
  ...overrides,
});

const focusMock = vi.fn();
const scrollIntoViewMock = vi.fn();
const DEALS_LIST_HEIGHT_STORAGE_KEY = 'crm:deals:list-height';

const mockMatchMedia = (matches: boolean) => {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
};

const mockTableHeight = (element: HTMLElement, height: number) => {
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue({
    bottom: height,
    height,
    left: 0,
    right: 0,
    top: 0,
    width: 0,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
};

const renderDealsList = (params: Partial<DealsListProps> = {}) => {
  const selectedDeal = params.selectedDeal === undefined ? createDeal() : params.selectedDeal;
  const sortedDeals = params.sortedDeals ?? (selectedDeal ? [selectedDeal] : []);
  let props: DealsListProps = {
    sortedDeals,
    selectedDeal,
    dealSearch: '',
    onDealSearchChange: vi.fn(),
    onDealSearchSubmit: vi.fn(),
    dealClientFilter: null,
    onDealClientFilterChange: vi.fn(),
    dealExecutorFilter: '',
    onDealExecutorFilterChange: vi.fn(),
    dealShowDeleted: false,
    onDealShowDeletedChange: vi.fn(),
    dealShowClosed: true,
    onDealShowClosedChange: vi.fn(),
    onDealOrderingChange: vi.fn(),
    users: [],
    dealsHasMore: false,
    dealsTotalCount: sortedDeals.length,
    dealsQueryKey: 'initial',
    isDealsListLoading: false,
    dealsListError: null,
    isLoadingMoreDeals: false,
    onLoadMoreDeals: vi.fn().mockResolvedValue(undefined),
    onSelectDeal: vi.fn(),
    onPinDeal: vi.fn().mockResolvedValue(undefined),
    onUnpinDeal: vi.fn().mockResolvedValue(undefined),
    currentUser: null,
    ...params,
  };
  const view = render(<DealsList {...props} />);
  return {
    rerender(next: Partial<DealsListProps>) {
      props = { ...props, ...next };
      view.rerender(<DealsList {...props} />);
    },
  };
};

describe('DealsList dealRowFocusRequest', () => {
  beforeEach(() => {
    window.localStorage.clear();
    mockMatchMedia(true);
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      value: 1000,
      writable: true,
    });
    focusMock.mockClear();
    scrollIntoViewMock.mockClear();
    Object.defineProperty(HTMLElement.prototype, 'focus', {
      configurable: true,
      value: focusMock,
      writable: true,
    });
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoViewMock,
      writable: true,
    });
  });

  it('focuses selected row when request dealId matches selected deal', () => {
    const selectedDeal = createDeal({ id: 'deal-1' });

    renderDealsList({
      selectedDeal,
      sortedDeals: [selectedDeal],
      dealRowFocusRequest: { dealId: 'deal-1', nonce: 1 },
    });

    expect(focusMock).toHaveBeenCalledTimes(1);
    expect(focusMock).toHaveBeenCalledWith({ preventScroll: true });
  });

  it('does not focus row when request dealId does not match selected deal', () => {
    const selectedDeal = createDeal({ id: 'deal-1' });

    renderDealsList({
      selectedDeal,
      sortedDeals: [selectedDeal],
      dealRowFocusRequest: { dealId: 'deal-2', nonce: 1 },
    });

    expect(focusMock).not.toHaveBeenCalled();
  });

  it('does not focus row again on rerender with the same nonce', () => {
    const selectedDeal = createDeal({ id: 'deal-1' });

    const view = renderDealsList({
      selectedDeal,
      sortedDeals: [selectedDeal],
      dealRowFocusRequest: { dealId: 'deal-1', nonce: 7 },
    });

    expect(focusMock).toHaveBeenCalledTimes(1);

    view.rerender({ dealRowFocusRequest: { dealId: 'deal-1', nonce: 7 } });

    expect(focusMock).toHaveBeenCalledTimes(1);
  });

  it('submits search on form submit', () => {
    const onDealSearchSubmit = vi.fn();

    renderDealsList({ onDealSearchSubmit });

    const searchInput = screen.getByLabelText('Поиск по сделкам');
    fireEvent.submit(searchInput.closest('form') as HTMLFormElement);

    expect(onDealSearchSubmit).toHaveBeenCalledTimes(1);
  });

  it('filters active deals by the clicked client ID and exposes a clearable filter', () => {
    const onDealClientFilterChange = vi.fn();
    const onDealSearchSubmit = vi.fn();
    const onSelectDeal = vi.fn();
    const clientName = 'Старостин Александр Викторович';
    const selectedDeal = createDeal({
      id: 'deal-with-client',
      clientName,
      clientActiveDealsCount: 2,
    });

    const view = renderDealsList({
      selectedDeal,
      sortedDeals: [
        selectedDeal,
        createDeal({ ...selectedDeal, id: 'same-name', clientId: 'client-2' }),
      ],
      onDealSearchSubmit,
      onDealClientFilterChange,
      onSelectDeal,
    });

    const [, counter] = screen.getAllByRole('button', {
      name: `Показать активные сделки клиента ${clientName}`,
    });
    expect(counter).toHaveTextContent('2');
    fireEvent.click(counter);

    const clientFilter = { id: 'client-2', name: clientName };
    expect(onDealClientFilterChange).toHaveBeenCalledWith(clientFilter);
    expect(onDealSearchSubmit).not.toHaveBeenCalled();
    expect(onSelectDeal).not.toHaveBeenCalled();

    view.rerender({ dealClientFilter: clientFilter });
    fireEvent.click(screen.getByRole('button', { name: /Снять фильтр по клиенту Старостин/ }));
    expect(onDealClientFilterChange).toHaveBeenLastCalledWith(null);
  });

  it('pins an available seller deal and renders the pin icon button', () => {
    const onPinDeal = vi.fn().mockResolvedValue(undefined);
    const currentUser = { id: 'seller-1', username: 'seller', roles: [] };
    const deal = createDeal({ id: 'deal-to-pin', seller: currentUser.id, isPinned: false });

    renderDealsList({
      selectedDeal: deal,
      sortedDeals: [deal],
      currentUser,
      onPinDeal,
    });

    const pinButton = screen.getByRole('button', { name: 'Закрепить сделку' });
    expect(pinButton).toHaveAttribute('title', 'Закрепить');
    expect(pinButton.querySelector('svg')).toBeInTheDocument();
    fireEvent.click(pinButton);

    expect(onPinDeal).toHaveBeenCalledWith('deal-to-pin');
  });

  it('unpins an available pinned deal and renders a distinct icon', () => {
    const onUnpinDeal = vi.fn().mockResolvedValue(undefined);
    const currentUser = { id: 'admin-1', username: 'admin', roles: ['Admin'] };
    const unpinnedDeal = createDeal({ id: 'deal-to-unpin', seller: 'seller-1', isPinned: false });
    const view = renderDealsList({
      selectedDeal: unpinnedDeal,
      sortedDeals: [unpinnedDeal],
      currentUser,
      onUnpinDeal,
    });
    const pinMarkup = screen.getByRole('button', { name: 'Закрепить сделку' }).innerHTML;
    const pinnedDeal = { ...unpinnedDeal, isPinned: true };

    view.rerender({ sortedDeals: [pinnedDeal], selectedDeal: pinnedDeal });

    const unpinButton = screen.getByRole('button', { name: 'Открепить сделку' });
    expect(unpinButton).toHaveAttribute('title', 'Открепить');
    expect(unpinButton.innerHTML).not.toBe(pinMarkup);
    fireEvent.click(unpinButton);

    expect(onUnpinDeal).toHaveBeenCalledWith('deal-to-unpin');
  });

  it('does not render pin controls without permission', () => {
    const deal = createDeal({ seller: 'seller-1' });

    renderDealsList({
      selectedDeal: deal,
      sortedDeals: [deal],
      currentUser: { id: 'other-user', username: 'other', roles: [] },
    });

    expect(screen.queryByRole('button', { name: 'Закрепить сделку' })).not.toBeInTheDocument();
  });

  it('clears search via clear button', () => {
    const onDealSearchSubmit = vi.fn();

    renderDealsList({ dealSearch: 'ипотека', onDealSearchSubmit });

    fireEvent.click(screen.getByRole('button', { name: 'Очистить поиск сделок' }));

    expect(onDealSearchSubmit).toHaveBeenCalledTimes(1);
    expect(onDealSearchSubmit).toHaveBeenCalledWith('');
  });

  it('refreshes deals list via refresh button', () => {
    const onRefreshDealsList = vi.fn().mockResolvedValue(undefined);

    renderDealsList({ onRefreshDealsList });

    fireEvent.click(screen.getByRole('button', { name: 'Обновить сделки' }));

    expect(onRefreshDealsList).toHaveBeenCalledTimes(1);
  });

  it('disables refresh button and shows loading label while refresh is in progress', () => {
    renderDealsList({
      onRefreshDealsList: vi.fn().mockResolvedValue(undefined),
      isRefreshingDealsList: true,
    });

    expect(screen.getByRole('button', { name: 'Обновляем сделки' })).toBeDisabled();
  });

  it('shows loading and retry states and blocks pagination during refresh', () => {
    const onRefreshDealsList = vi.fn().mockResolvedValue(undefined);
    const onRetryDealsList = vi.fn().mockResolvedValue(undefined);
    const onLoadMoreDeals = vi.fn().mockResolvedValue(undefined);
    const view = renderDealsList({
      selectedDeal: null,
      sortedDeals: [],
      dealsHasMore: true,
      isDealsListLoading: true,
      onRefreshDealsList,
      onLoadMoreDeals,
    });

    expect(screen.getByRole('status')).toHaveTextContent('Загружаем сделки…');
    const loadMore = screen.getByRole('button', { name: 'Показать ещё' });
    expect(loadMore).toBeDisabled();
    fireEvent.click(loadMore);
    expect(onLoadMoreDeals).not.toHaveBeenCalled();

    view.rerender({ isDealsListLoading: false, dealsListError: 'Не удалось загрузить сделки' });
    expect(screen.getByRole('alert')).toHaveTextContent('Не удалось загрузить сделки');
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    expect(onRefreshDealsList).toHaveBeenCalledTimes(1);

    view.rerender({ onRetryDealsList });
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    expect(onRetryDealsList).toHaveBeenCalledTimes(1);
    expect(onRefreshDealsList).toHaveBeenCalledTimes(1);
  });

  it('shows and toggles the server default sort and resets the deadline sort', () => {
    const onDealOrderingChange = vi.fn();
    const view = renderDealsList({ onDealOrderingChange });
    const nextContact = screen.getByRole('button', { name: /Сортировать по следующему контакту/ });
    const deadline = screen.getByRole('button', { name: /Сортировать по крайнему сроку/ });

    expect(nextContact.closest('th')).toHaveAttribute('aria-sort', 'ascending');
    expect(deadline.closest('th')).not.toHaveAttribute('aria-sort');
    fireEvent.click(nextContact);
    expect(onDealOrderingChange).toHaveBeenLastCalledWith('-next_contact_date');

    view.rerender({ dealOrdering: '-next_contact_date' });
    expect(nextContact.closest('th')).toHaveAttribute('aria-sort', 'descending');
    fireEvent.click(nextContact);
    expect(onDealOrderingChange).toHaveBeenLastCalledWith(undefined);
    fireEvent.click(deadline);
    expect(onDealOrderingChange).toHaveBeenLastCalledWith('expected_close');

    view.rerender({ dealOrdering: 'expected_close' });
    expect(deadline.closest('th')).toHaveAttribute('aria-sort', 'ascending');
    fireEvent.click(deadline);
    expect(onDealOrderingChange).toHaveBeenLastCalledWith('-expected_close');

    view.rerender({ dealOrdering: '-expected_close' });
    expect(deadline.closest('th')).toHaveAttribute('aria-sort', 'descending');
    fireEvent.click(deadline);
    expect(onDealOrderingChange).toHaveBeenLastCalledWith(undefined);
  });

  it('returns to the top only when the applied query changes', () => {
    const view = renderDealsList();
    const tableScroll = screen.getByTestId('deals-list-scroll');
    tableScroll.scrollTop = 160;

    view.rerender({ dealSearch: 'Ввод без отправки' });
    expect(tableScroll.scrollTop).toBe(160);
    view.rerender({ dealsQueryKey: 'next-query' });
    expect(tableScroll.scrollTop).toBe(0);
  });

  it('labels pins as a separate group without changing their relative order', () => {
    renderDealsList({
      sortedDeals: [
        createDeal({ id: 'pin-1', title: 'Pinned Z', isPinned: true }),
        createDeal({ id: 'pin-2', title: 'Pinned A', isPinned: true }),
        createDeal({ id: 'regular', title: 'Regular' }),
      ],
      dealsTotalCount: 19,
    });

    expect(screen.getByRole('status')).toHaveTextContent('Загружено 3 из 19');
    expect(
      screen
        .getAllByRole('row')
        .slice(1)
        .map((row) => row.firstElementChild?.textContent),
    ).toEqual(['Закреплённые', 'Pinned Z', 'Pinned A', 'Остальные сделки', 'Regular']);
  });

  it('marks closed and deleted rows and gives their deadlines neutral styling', () => {
    renderDealsList({
      sortedDeals: [
        createDeal({
          status: 'lost',
          deletedAt: '2026-01-03T00:00:00Z',
          expectedClose: '2026-01-01',
        }),
      ],
    });

    expect(screen.getByRole('checkbox', { name: 'Включать закрытые' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Включать удалённые' })).not.toBeChecked();
    expect(screen.getByText('Закрыта (проигрыш)')).toBeInTheDocument();
    expect(screen.getByText(/^Удалена:/)).toBeInTheDocument();
    expect(screen.getByText('01.01.2026')).toHaveClass('bg-slate-100', 'text-slate-600');
  });

  it('selects deal from the mobile card list', () => {
    mockMatchMedia(false);
    const onSelectDeal = vi.fn();
    const selectedDeal = createDeal({ id: 'mobile-deal', title: 'Mobile Deal' });

    renderDealsList({
      selectedDeal,
      sortedDeals: [selectedDeal],
      onSelectDeal,
    });

    expect(screen.queryByTestId('deals-list-scroll')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Открыть сделку Mobile Deal' }));

    expect(onSelectDeal).toHaveBeenCalledWith('mobile-deal');
  });

  it('provides sort and client actions independently of opening the mobile card', () => {
    mockMatchMedia(false);
    const onSelectDeal = vi.fn();
    const onDealClientFilterChange = vi.fn();
    const deal = createDeal({ clientName: 'Клиент', clientActiveDealsCount: 1 });
    renderDealsList({ sortedDeals: [deal], onSelectDeal, onDealClientFilterChange });

    expect(screen.getByRole('button', { name: /Сортировать по крайнему сроку/ })).toBeEnabled();
    const clientButton = screen.getByRole('button', {
      name: 'Показать активные сделки клиента Клиент',
    });
    expect(clientButton.parentElement?.closest('button')).toBeNull();
    fireEvent.click(clientButton);
    expect(onDealClientFilterChange).toHaveBeenCalledWith({ id: 'client-1', name: 'Клиент' });
    expect(onSelectDeal).not.toHaveBeenCalled();
  });

  it('uses compact default height for the desktop deals table', () => {
    renderDealsList();

    expect(screen.queryByRole('button', { name: 'Открыть сделку Deal 1' })).not.toBeInTheDocument();
    expect(screen.getByTestId('deals-list-scroll')).toHaveStyle({ height: '26vh' });
  });

  it('restores saved desktop deals table height from localStorage', () => {
    window.localStorage.setItem(DEALS_LIST_HEIGHT_STORAGE_KEY, '360px');

    renderDealsList();

    expect(screen.getByTestId('deals-list-scroll')).toHaveStyle({ height: '360px' });
  });

  it('falls back to compact default height when saved table height is invalid', () => {
    window.localStorage.setItem(DEALS_LIST_HEIGHT_STORAGE_KEY, 'not-a-size');

    renderDealsList();

    expect(screen.getByTestId('deals-list-scroll')).toHaveStyle({ height: '26vh' });
  });

  it('resizes the desktop deals table by dragging the separator', () => {
    renderDealsList();

    const tableScroll = screen.getByTestId('deals-list-scroll');
    mockTableHeight(tableScroll, 300);

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Изменить высоту списка сделок' }), {
      clientY: 300,
      pointerId: 1,
    });
    fireEvent.pointerMove(window, { clientY: 380 });
    fireEvent.pointerUp(window);

    expect(tableScroll).toHaveStyle({ height: '380px' });
    expect(window.localStorage.getItem(DEALS_LIST_HEIGHT_STORAGE_KEY)).toBe('380px');
  });

  it('does not resize the desktop deals table below the minimum height', () => {
    renderDealsList();

    const tableScroll = screen.getByTestId('deals-list-scroll');
    mockTableHeight(tableScroll, 300);

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Изменить высоту списка сделок' }), {
      clientY: 300,
      pointerId: 1,
    });
    fireEvent.pointerMove(window, { clientY: 0 });
    fireEvent.pointerUp(window);

    expect(tableScroll).toHaveStyle({ height: '220px' });
    expect(window.localStorage.getItem(DEALS_LIST_HEIGHT_STORAGE_KEY)).toBe('220px');
  });

  it('does not resize the desktop deals table above the viewport limit', () => {
    renderDealsList();

    const tableScroll = screen.getByTestId('deals-list-scroll');
    mockTableHeight(tableScroll, 650);

    fireEvent.pointerDown(screen.getByRole('button', { name: 'Изменить высоту списка сделок' }), {
      clientY: 300,
      pointerId: 1,
    });
    fireEvent.pointerMove(window, { clientY: 500 });
    fireEvent.pointerUp(window);

    expect(tableScroll).toHaveStyle({ height: '700px' });
    expect(window.localStorage.getItem(DEALS_LIST_HEIGHT_STORAGE_KEY)).toBe('700px');
  });

  it('resizes the desktop deals table with arrow and boundary keys', () => {
    renderDealsList();

    const tableScroll = screen.getByTestId('deals-list-scroll');
    const separator = screen.getByRole('button', { name: 'Изменить высоту списка сделок' });
    mockTableHeight(tableScroll, 300);

    fireEvent.keyDown(separator, { key: 'ArrowDown' });
    expect(tableScroll).toHaveStyle({ height: '316px' });

    fireEvent.keyDown(separator, { key: 'Home' });
    expect(tableScroll).toHaveStyle({ height: '220px' });

    fireEvent.keyDown(separator, { key: 'End' });
    expect(tableScroll).toHaveStyle({ height: '700px' });
  });
});
