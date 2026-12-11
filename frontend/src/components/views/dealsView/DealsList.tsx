import React from 'react';
import type { Deal } from '../../../types';
import { ClientNameIndicators } from '../../clients/ClientNameIndicators';
import { Button, IconButton } from '../../common/Button';

import { ColoredLabel } from '../../common/ColoredLabel';
import { TableHeadCell } from '../../common/TableHeadCell';
import { DataTableShell } from '../../common/table/DataTableShell';
import { EmptyTableState } from '../../common/table/EmptyTableState';
import { TABLE_CELL_CLASS_LG, TABLE_THEAD_CLASS } from '../../common/tableStyles';

import { DealsListHeader } from './DealsListHeader';
import type { DealsListProps } from './dealsListTypes';
import {
  closedDealStatuses,
  formatDate,
  formatDeletedAt,
  getDealDeadlineBadge,
  statusLabels,
} from './helpers';
import {
  MAX_DEALS_LIST_HEIGHT_VIEWPORT_RATIO,
  MIN_DEALS_LIST_HEIGHT_PX,
  type DealsSortKey,
  useDealsListController,
} from './hooks/useDealsListController';

const SORT_COLUMNS = {
  nextContact: { label: 'След. контакт', action: 'Сортировать по следующему контакту' },
  deadline: { label: 'Крайний срок', action: 'Сортировать по крайнему сроку' },
} as const;

const renderNextContact = (date: Deal['nextContactDate']) =>
  date ? (
    <span className="font-semibold text-slate-900">{formatDate(date)}</span>
  ) : (
    <span className="text-xs font-semibold text-rose-600">Не назначено</span>
  );

export const DealsList: React.FC<DealsListProps> = ({
  sortedDeals,
  selectedDeal,
  dealRowFocusRequest,
  dealSearch,
  onDealSearchChange,
  onDealSearchSubmit,
  onRefreshDealsList,
  onRetryDealsList = onRefreshDealsList,
  dealClientFilter,
  onDealClientFilterChange,
  dealExecutorFilter,
  onDealExecutorFilterChange,
  dealShowDeleted,
  onDealShowDeletedChange,
  dealShowClosed,
  onDealShowClosedChange,
  dealOrdering,
  onDealOrderingChange,
  users,
  dealsHasMore,
  dealsTotalCount,
  dealsQueryKey,
  isDealsListLoading,
  dealsListError,
  isLoadingMoreDeals,
  isRefreshingDealsList = false,
  onLoadMoreDeals,
  onSelectDeal,
  onPinDeal,
  onUnpinDeal,
  currentUser,
  clients = [],
  clientDuplicateHints = {},
  onClientFindSimilar,
  onClientNormalizeName,
}) => {
  const {
    clientsById,
    dealsListHeight,
    getAriaSort,
    getColumnTitleClass,
    getSortIndicator,
    getSortLabel,
    handleResizeKeyDown,
    handleResizePointerDown,
    isDesktopLayout,
    selectedRowRef,
    tableScrollRef,
    toggleColumnSort,
  } = useDealsListController({
    selectedDeal,
    selectedDealIsListed: sortedDeals.some((deal) => deal.id === selectedDeal?.id),
    dealRowFocusRequest,
    dealsQueryKey,
    dealOrdering,
    onDealOrderingChange,
    clients,
  });

  const pinnedDeals = sortedDeals.filter((deal) => deal.isPinned);
  const dealGroups = pinnedDeals.length
    ? [
        { label: 'Закреплённые', deals: pinnedDeals },
        { label: 'Остальные сделки', deals: sortedDeals.filter((deal) => !deal.isPinned) },
      ].filter((group) => group.deals.length > 0)
    : [{ label: '', deals: sortedDeals }];

  const renderSortButton = (key: DealsSortKey, className: string) => (
    <Button
      type="button"
      onClick={() => toggleColumnSort(key)}
      aria-label={`${SORT_COLUMNS[key].action}, текущий порядок ${getSortLabel(key)}`}
      className={`gap-2 focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:ring-offset-2 ${className}`}
    >
      <span className={getColumnTitleClass(key)}>{SORT_COLUMNS[key].label}</span>
      <span aria-hidden="true" className="text-[11px] font-semibold text-slate-900">
        {getSortIndicator(key)}
      </span>
    </Button>
  );

  const renderClient = (deal: Deal) => {
    const client = clientsById.get(deal.clientId) ?? null;
    const name = deal.clientName || client?.name;
    if (!name) return '—';

    return (
      <span className="inline-flex flex-wrap items-center gap-2">
        <ClientNameIndicators
          client={client}
          hint={client ? clientDuplicateHints[client.id] : undefined}
          onFindSimilar={onClientFindSimilar}
          onNormalizeName={onClientNormalizeName}
        />
        <span>{name}</span>
        {deal.clientActiveDealsCount !== undefined && (
          <Button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onDealClientFilterChange({ id: deal.clientId, name });
            }}
            variant="quiet"
            size="sm"
            icon="deals"
            className="h-7 min-h-7 px-2 font-semibold text-sky-700 hover:text-sky-900"
            aria-label={`Показать активные сделки клиента ${name}`}
            title={`Показать активные сделки клиента ${name}`}
          >
            {deal.clientActiveDealsCount}
          </Button>
        )}
      </span>
    );
  };

  const renderPin = (deal: Deal) =>
    currentUser &&
    (currentUser.roles?.includes('Admin') || deal.seller === currentUser.id) && (
      <IconButton
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          const togglePin = deal.isPinned ? onUnpinDeal : onPinDeal;
          void togglePin(deal.id);
        }}
        icon={deal.isPinned ? 'pinOff' : 'pin'}
        label={deal.isPinned ? 'Открепить сделку' : 'Закрепить сделку'}
        title={deal.isPinned ? 'Открепить' : 'Закрепить'}
        tone={deal.isPinned ? 'danger' : 'neutral'}
        size="sm"
        className="shrink-0"
      />
    );

  const renderStatus = (deal: Deal) => {
    const closed = closedDealStatuses.includes(deal.status);
    if (!closed && !deal.deletedAt) return null;

    return (
      <div className="flex flex-wrap gap-1">
        {closed && (
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
            {statusLabels[deal.status]}
          </span>
        )}
        {deal.deletedAt && (
          <span className="rounded-full bg-rose-50 px-2 py-0.5 text-xs font-medium text-rose-700">
            Удалена: {formatDeletedAt(deal.deletedAt)}
          </span>
        )}
      </div>
    );
  };

  const renderDeadline = (deal: Deal) => {
    const badge = getDealDeadlineBadge(
      deal.expectedClose,
      Boolean(deal.deletedAt) || closedDealStatuses.includes(deal.status),
    );
    return (
      <span className={`inline-flex rounded-full border px-2 py-1 text-xs ${badge.className}`}>
        {badge.label}
      </span>
    );
  };

  const errorContent = dealsListError && (
    <div className="flex flex-wrap items-center justify-center gap-2 text-sm text-rose-700">
      <span role="alert">{dealsListError}</span>
      {onRetryDealsList && (
        <Button
          type="button"
          size="sm"
          variant="quiet"
          onClick={() => void onRetryDealsList()}
          disabled={isDealsListLoading || isRefreshingDealsList}
        >
          Повторить
        </Button>
      )}
    </div>
  );
  const emptyContent = isDealsListLoading ? (
    <span role="status">Загружаем сделки…</span>
  ) : (
    errorContent || 'Сделки не найдены.'
  );

  return (
    <>
      <DealsListHeader
        totalCount={
          sortedDeals.length || (!isDealsListLoading && !dealsListError) ? dealsTotalCount : null
        }
        visibleCount={sortedDeals.length}
        search={dealSearch}
        onSearchChange={onDealSearchChange}
        onSearchSubmit={onDealSearchSubmit}
        onRefresh={onRefreshDealsList}
        isRefreshing={isRefreshingDealsList || isDealsListLoading}
        clientFilter={dealClientFilter}
        onClearClientFilter={() => onDealClientFilterChange(null)}
        executorFilter={dealExecutorFilter}
        onExecutorFilterChange={onDealExecutorFilterChange}
        showDeleted={dealShowDeleted}
        onShowDeletedChange={onDealShowDeletedChange}
        showClosed={dealShowClosed}
        onShowClosedChange={onDealShowClosedChange}
        users={users}
      />

      {sortedDeals.length > 0 && errorContent && (
        <div className="border-b border-rose-100 bg-rose-50 px-4 py-2">{errorContent}</div>
      )}

      <DataTableShell>
        {isDesktopLayout && (
          <div
            ref={tableScrollRef}
            data-testid="deals-list-scroll"
            className="hidden overflow-y-auto bg-white/95 md:block"
            style={{
              height: dealsListHeight,
              minHeight: `${MIN_DEALS_LIST_HEIGHT_PX}px`,
              maxHeight: `${MAX_DEALS_LIST_HEIGHT_VIEWPORT_RATIO * 100}vh`,
            }}
          >
            <table className="deals-table min-w-full border-collapse text-left text-sm">
              <thead className={`sticky top-0 backdrop-blur ${TABLE_THEAD_CLASS}`}>
                <tr>
                  <TableHeadCell className="min-w-[260px]">Сделка</TableHeadCell>
                  <TableHeadCell className="min-w-[200px]">Клиент</TableHeadCell>
                  <TableHeadCell
                    align="right"
                    className="min-w-[200px]"
                    aria-sort={getAriaSort('nextContact')}
                  >
                    {renderSortButton('nextContact', 'flex w-full justify-end')}
                  </TableHeadCell>
                  <TableHeadCell
                    align="center"
                    className="min-w-[180px]"
                    aria-sort={getAriaSort('deadline')}
                  >
                    {renderSortButton('deadline', 'flex w-full justify-center')}
                  </TableHeadCell>
                  <TableHeadCell className="min-w-[190px]">Исполнитель</TableHeadCell>
                </tr>
              </thead>
              {sortedDeals.length ? (
                dealGroups.map(({ label, deals }) => (
                  <tbody key={label} className="bg-white">
                    {label && (
                      <tr>
                        <th
                          scope="rowgroup"
                          colSpan={5}
                          className="bg-slate-50 px-4 py-1.5 text-xs font-semibold text-slate-600"
                        >
                          {label}
                        </th>
                      </tr>
                    )}
                    {deals.map((deal) => {
                      const isDeleted = Boolean(deal.deletedAt);
                      const deletedTextClass = isDeleted
                        ? 'line-through decoration-rose-500/80'
                        : '';
                      const isSelected = selectedDeal?.id === deal.id;
                      const isPinned = Boolean(deal.isPinned);
                      const rowClassName = [
                        'transition-colors',
                        'cursor-pointer',
                        'even:bg-slate-50/40',
                        'border-l-4 border-transparent',
                        'hover:bg-slate-50/80 hover:border-sky-500',
                        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:ring-offset-2 focus-visible:ring-offset-white',
                        isSelected
                          ? 'bg-blue-100/80 border-blue-600 shadow-sm ring-2 ring-blue-400/60 ring-inset'
                          : isPinned
                            ? 'border-rose-500 ring-2 ring-rose-500/40 ring-inset'
                            : '',
                        isDeleted ? 'opacity-60' : '',
                      ]
                        .filter(Boolean)
                        .join(' ');
                      return (
                        <tr
                          key={deal.id}
                          onClick={() => onSelectDeal(deal.id)}
                          onKeyDown={(event) => {
                            if (event.target !== event.currentTarget) {
                              return;
                            }
                            if (event.key === 'Enter' || event.key === ' ') {
                              event.preventDefault();
                              onSelectDeal(deal.id);
                            }
                          }}
                          tabIndex={0}
                          aria-selected={isSelected}
                          className={rowClassName}
                          ref={(element) => {
                            if (deal.id === selectedDeal?.id) {
                              selectedRowRef.current = element;
                            }
                          }}
                        >
                          <td className={`${TABLE_CELL_CLASS_LG} ${deletedTextClass}`}>
                            <div className="flex items-start gap-2">
                              {renderPin(deal)}
                              <div className="space-y-1">
                                <p
                                  className={`text-base font-semibold text-slate-900 ${deletedTextClass}`}
                                >
                                  {deal.title}
                                </p>
                                {renderStatus(deal)}
                              </div>
                            </div>
                          </td>
                          <td
                            className={`${TABLE_CELL_CLASS_LG} text-sm text-slate-900 ${deletedTextClass}`}
                          >
                            {renderClient(deal)}
                          </td>
                          <td
                            className={`${TABLE_CELL_CLASS_LG} text-sm text-right ${deletedTextClass}`}
                          >
                            {renderNextContact(deal.nextContactDate)}
                          </td>
                          <td
                            className={`${TABLE_CELL_CLASS_LG} text-sm font-semibold text-center ${deletedTextClass}`}
                          >
                            {renderDeadline(deal)}
                          </td>
                          <td
                            className={`${TABLE_CELL_CLASS_LG} text-sm text-slate-900 ${deletedTextClass}`}
                          >
                            <ColoredLabel
                              value={deal.executorName}
                              fallback="—"
                              className={`text-sm text-slate-900 font-semibold ${deletedTextClass}`}
                              showDot={false}
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                ))
              ) : (
                <tbody className="bg-white">
                  <EmptyTableState colSpan={5}>{emptyContent}</EmptyTableState>
                </tbody>
              )}
            </table>
          </div>
        )}
        {isDesktopLayout && (
          <Button
            type="button"
            aria-label="Изменить высоту списка сделок"
            title="Изменить высоту списка сделок"
            onPointerDown={handleResizePointerDown}
            onKeyDown={handleResizeKeyDown}
            aria-keyshortcuts="ArrowUp ArrowDown Home End"
            className="hidden h-3 w-full cursor-row-resize border-y border-slate-200 bg-slate-50 transition hover:bg-sky-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:ring-inset md:flex md:items-center md:justify-center"
          >
            <span className="h-1 w-12 rounded-full bg-slate-300" aria-hidden="true" />
          </Button>
        )}
        {!isDesktopLayout && (
          <div className="bg-white">
            <div className="flex flex-wrap gap-2 border-b border-slate-200 px-4 py-2">
              {renderSortButton('nextContact', '')}
              {renderSortButton('deadline', '')}
            </div>
            {sortedDeals.length ? (
              dealGroups.map(({ label, deals }) => (
                <section
                  key={label}
                  aria-label={label || undefined}
                  className="divide-y divide-slate-200"
                >
                  {label && (
                    <h3 className="bg-slate-50 px-4 py-1.5 text-xs font-semibold text-slate-600">
                      {label}
                    </h3>
                  )}
                  {deals.map((deal) => {
                    const isSelected = selectedDeal?.id === deal.id;
                    return (
                      <article
                        key={deal.id}
                        tabIndex={-1}
                        onClick={() => onSelectDeal(deal.id)}
                        ref={(element) => {
                          if (isSelected) selectedRowRef.current = element;
                        }}
                        className={`cursor-pointer space-y-3 border-l-4 px-4 py-4 transition focus-visible:ring-2 focus-visible:ring-sky-500 ${
                          isSelected
                            ? 'border-sky-600 bg-sky-50'
                            : deal.isPinned
                              ? 'border-rose-500 bg-white'
                              : 'border-transparent bg-white hover:border-sky-400 hover:bg-slate-50'
                        } ${deal.deletedAt ? 'opacity-60' : ''}`}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <Button
                            type="button"
                            variant="link"
                            onClick={(event) => {
                              event.stopPropagation();
                              onSelectDeal(deal.id);
                            }}
                            aria-label={`Открыть сделку ${deal.title}`}
                            aria-current={isSelected || undefined}
                            className="h-auto min-h-0 min-w-0 justify-start px-0 py-0 text-left text-base font-semibold break-words whitespace-normal"
                          >
                            {deal.title}
                          </Button>
                          {renderPin(deal)}
                        </div>
                        {renderStatus(deal)}
                        <div className="text-sm text-slate-600">{renderClient(deal)}</div>
                        <div className="grid grid-cols-2 gap-2 text-xs">
                          <div className="rounded-xl bg-slate-50 px-3 py-2">
                            <p className="font-semibold tracking-wide text-slate-500 uppercase">
                              След. контакт
                            </p>
                            <p className="mt-1">{renderNextContact(deal.nextContactDate)}</p>
                          </div>
                          <div className="rounded-xl bg-slate-50 px-3 py-2">
                            <p className="mb-1 font-semibold tracking-wide text-slate-500 uppercase">
                              Крайний срок
                            </p>
                            {renderDeadline(deal)}
                          </div>
                        </div>
                        <p className="text-xs text-slate-600">
                          Исполнитель: {deal.executorName || '—'}
                        </p>
                      </article>
                    );
                  })}
                </section>
              ))
            ) : (
              <div className="px-4 py-8 text-center text-sm text-slate-500">{emptyContent}</div>
            )}
          </div>
        )}
      </DataTableShell>

      {dealsHasMore && (
        <div className="border-t border-slate-100 bg-slate-50/70 px-4 py-3 text-center">
          <Button
            type="button"
            onClick={onLoadMoreDeals}
            disabled={isDealsListLoading || isRefreshingDealsList}
            isLoading={isLoadingMoreDeals}
            loadingLabel="Загрузка…"
            variant="quiet"
            size="sm"
          >
            Показать ещё
          </Button>
        </div>
      )}
    </>
  );
};
