import type { User } from '../../../types';
import { IconButton } from '../../common/Button';
import type { DealClientFilter } from './dealsListTypes';
import { getUserDisplayName } from './helpers';

interface DealsListHeaderProps {
  totalCount: number | null;
  visibleCount: number;
  search: string;
  onSearchChange: (value: string) => void;
  onSearchSubmit: (value?: string) => void;
  clientFilter: DealClientFilter | null;
  onClearClientFilter: () => void;
  onRefresh?: () => Promise<void>;
  isRefreshing: boolean;
  executorFilter: string;
  onExecutorFilterChange: (value: string) => void;
  showDeleted: boolean;
  onShowDeletedChange: (value: boolean) => void;
  showClosed: boolean;
  onShowClosedChange: (value: boolean) => void;
  users: User[];
}

export function DealsListHeader({
  totalCount,
  visibleCount,
  search,
  onSearchChange,
  onSearchSubmit,
  clientFilter,
  onClearClientFilter,
  onRefresh,
  isRefreshing,
  executorFilter,
  onExecutorFilterChange,
  showDeleted,
  onShowDeletedChange,
  showClosed,
  onShowClosedChange,
  users,
}: DealsListHeaderProps) {
  return (
    <div className="flex flex-wrap items-center gap-3 border-b border-slate-200/80 bg-gradient-to-r from-slate-50 via-white to-blue-50/70 px-4 py-3">
      {totalCount !== null && (
        <span role="status" className="text-sm text-slate-500 whitespace-nowrap">
          Загружено {visibleCount} из {totalCount}
        </span>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-xs font-semibold text-slate-500 whitespace-nowrap">
          <input
            id="dealShowClosed"
            type="checkbox"
            checked={showClosed}
            onChange={(event) => onShowClosedChange(event.target.checked)}
            className="check"
          />
          Включать закрытые
        </label>
        <label className="flex items-center gap-2 text-xs font-semibold text-slate-500 whitespace-nowrap">
          <input
            id="dealShowDeleted"
            type="checkbox"
            checked={showDeleted}
            onChange={(event) => onShowDeletedChange(event.target.checked)}
            className="check"
          />
          Включать удалённые
        </label>
        <div className="flex min-w-[200px] items-center gap-2">
          <label
            htmlFor="dealExecutorFilter"
            className="text-xs font-semibold text-slate-500 whitespace-nowrap"
          >
            Исполнитель
          </label>
          <select
            id="dealExecutorFilter"
            value={executorFilter}
            onChange={(event) => onExecutorFilterChange(event.target.value)}
            aria-label="Фильтр по исполнителю"
            className="field field-select"
          >
            <option value="">Все</option>
            {users.map((user) => (
              <option key={user.id} value={user.id}>
                {getUserDisplayName(user)}
              </option>
            ))}
          </select>
        </div>
      </div>

      {clientFilter && (
        <span className="inline-flex max-w-full items-center gap-2 rounded-full bg-sky-50 py-1 pr-1 pl-3 text-sm text-sky-900">
          <span className="break-words">Клиент: {clientFilter.name}</span>
          <IconButton
            icon="close"
            label={`Снять фильтр по клиенту ${clientFilter.name}`}
            size="sm"
            onClick={onClearClientFilter}
            className="shrink-0 rounded-full"
          />
        </span>
      )}
      <div className="ml-auto w-full sm:max-w-sm sm:min-w-[220px] sm:flex-1">
        <label htmlFor="dealSearch" className="sr-only">
          Поиск по сделкам
        </label>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            onSearchSubmit();
          }}
          className="flex items-center gap-2"
        >
          <div className="relative min-w-0 flex-1">
            <input
              id="dealSearch"
              type="text"
              value={search}
              onChange={(event) => onSearchChange(event.target.value)}
              placeholder="Поиск по сделкам"
              className="field field-input pr-10"
            />
            {search && (
              <IconButton
                type="button"
                icon="close"
                label="Очистить поиск сделок"
                size="sm"
                onClick={() => onSearchSubmit('')}
                className="search-clear-btn"
              />
            )}
          </div>
          <IconButton type="submit" size="sm" icon="search" label="Найти сделки" />
          <IconButton
            type="button"
            size="sm"
            icon="refresh"
            label={isRefreshing ? 'Обновляем сделки' : 'Обновить сделки'}
            onClick={() => void onRefresh?.()}
            disabled={!onRefresh || isRefreshing}
          />
        </form>
      </div>
    </div>
  );
}
