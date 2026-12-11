import { useMemo, useState } from 'react';

import type { FilterParams } from '../api';
import type { Client } from '../types';

export const useDealFilters = () => {
  const [dealSearchInput, setDealSearchInput] = useState('');
  const [dealSearchApplied, setDealSearchApplied] = useState('');
  const [dealExecutorFilter, setDealExecutorFilterState] = useState('');
  const [dealShowDeleted, setDealShowDeletedState] = useState(false);
  const [dealShowClosed, setDealShowClosedState] = useState(false);
  const [dealOrdering, setDealOrderingState] = useState<string | undefined>(undefined);
  const [dealClientFilter, setDealClientFilter] = useState<Pick<Client, 'id' | 'name'> | null>(
    null,
  );

  const applyDealSearch = (nextSearch?: string) => {
    const rawValue = nextSearch ?? dealSearchInput;
    if (nextSearch !== undefined) {
      setDealSearchInput(rawValue);
    }
    setDealSearchApplied(rawValue.trim());
  };

  const showClientDeals = (
    client: Pick<Client, 'id' | 'name'>,
    options?: { includeClosed?: boolean },
  ) => {
    setDealSearchInput('');
    setDealSearchApplied('');
    setDealExecutorFilterState('');
    setDealShowDeletedState(false);
    setDealShowClosedState(options?.includeClosed ?? false);
    setDealClientFilter(client);
  };

  const clearDealClientFilter = () => setDealClientFilter(null);

  const resetDealFilters = () => {
    setDealSearchInput('');
    setDealSearchApplied('');
    setDealExecutorFilterState('');
    setDealShowDeletedState(false);
    setDealShowClosedState(false);
    setDealOrderingState(undefined);
    setDealClientFilter(null);
  };

  const filters = useMemo<FilterParams>(() => {
    const result: FilterParams = {};
    if (dealSearchApplied) {
      result.search = dealSearchApplied;
    }
    if (dealExecutorFilter) {
      result.executor = dealExecutorFilter;
    }
    if (dealShowDeleted) {
      result.show_deleted = true;
    }
    if (dealShowClosed) {
      result.show_closed = true;
    }
    if (dealOrdering) {
      result.ordering = dealOrdering;
    }
    if (dealClientFilter) {
      result.client = dealClientFilter.id;
    }
    return result;
  }, [
    dealSearchApplied,
    dealExecutorFilter,
    dealShowDeleted,
    dealShowClosed,
    dealOrdering,
    dealClientFilter,
  ]);

  return {
    dealSearchInput,
    setDealSearchInput,
    applyDealSearch,
    dealExecutorFilter,
    setDealExecutorFilter: setDealExecutorFilterState,
    dealShowDeleted,
    setDealShowDeleted: setDealShowDeletedState,
    dealShowClosed,
    setDealShowClosed: setDealShowClosedState,
    dealOrdering,
    setDealOrdering: setDealOrderingState,
    dealClientFilter,
    showClientDeals,
    clearDealClientFilter,
    resetDealFilters,
    filters,
  };
};
