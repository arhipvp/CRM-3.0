import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useDealFilters } from '../useDealFilters';

describe('useDealFilters', () => {
  it('starts in active deals for the selected client and keeps the sort order', () => {
    const { result } = renderHook(() => useDealFilters());
    const client = { id: 'client-1', name: 'Иван Иванов' };

    act(() => {
      result.current.applyDealSearch('ипотека');
      result.current.setDealExecutorFilter('42');
      result.current.setDealShowDeleted(true);
      result.current.setDealShowClosed(true);
      result.current.setDealOrdering('expected_close');
    });
    act(() => result.current.showClientDeals(client));

    expect(result.current.dealSearchInput).toBe('');
    expect(result.current.dealClientFilter).toEqual(client);
    expect(result.current.filters).toEqual({ client: 'client-1', ordering: 'expected_close' });
  });

  it('keeps the selected client through changes until its filter is cleared explicitly', () => {
    const { result } = renderHook(() => useDealFilters());
    const client = { id: 'client-1', name: 'Иван Иванов' };
    act(() => result.current.showClientDeals(client));

    act(() => result.current.applyDealSearch('каско'));
    expect(result.current.filters).toMatchObject({ client: client.id, search: 'каско' });
    act(() => result.current.setDealExecutorFilter('42'));
    expect(result.current.filters).toMatchObject({ client: client.id, executor: '42' });
    act(() => result.current.setDealShowClosed(true));
    expect(result.current.filters).toMatchObject({ client: client.id, show_closed: true });
    act(() => result.current.setDealShowDeleted(true));
    expect(result.current.filters).toMatchObject({ client: client.id, show_deleted: true });
    act(() => result.current.setDealOrdering('expected_close'));
    expect(result.current.filters).toMatchObject({ client: client.id, ordering: 'expected_close' });
    expect(result.current.dealClientFilter).toEqual(client);

    act(() => result.current.clearDealClientFilter());

    expect(result.current.dealClientFilter).toBeNull();
    expect(result.current.filters).toEqual({
      search: 'каско',
      executor: '42',
      show_closed: true,
      show_deleted: true,
      ordering: 'expected_close',
    });
  });

  it('includes closed deals for the separate Clients view entry point', () => {
    const { result } = renderHook(() => useDealFilters());

    act(() => {
      result.current.showClientDeals(
        { id: 'client-1', name: 'Иван Иванов' },
        { includeClosed: true },
      );
    });

    expect(result.current.filters).toEqual({ client: 'client-1', show_closed: true });
  });

  it('resets every filter when explicitly requested', () => {
    const { result } = renderHook(() => useDealFilters());

    act(() => {
      result.current.showClientDeals({ id: 'client-1', name: 'Иван Иванов' });
      result.current.applyDealSearch('ипотека');
      result.current.setDealExecutorFilter('42');
      result.current.setDealShowDeleted(true);
      result.current.setDealShowClosed(true);
      result.current.setDealOrdering('-created_at');
    });
    act(() => result.current.resetDealFilters());

    expect(result.current.dealSearchInput).toBe('');
    expect(result.current.dealExecutorFilter).toBe('');
    expect(result.current.dealShowDeleted).toBe(false);
    expect(result.current.dealShowClosed).toBe(false);
    expect(result.current.dealOrdering).toBeUndefined();
    expect(result.current.dealClientFilter).toBeNull();
    expect(result.current.filters).toEqual({});
  });
});
