import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DriveFile } from '../../../../types';
import { DealNotesSection } from '../DealNotesSection';

const note = {
  id: 'note-1',
  dealId: 'deal-1',
  body: 'Test note bampadu.ru/form',
  authorName: 'Agent',
  isImportant: false,
  createdAt: '2024-01-01T00:00:00Z',
  updatedAt: '2024-01-01T00:00:00Z',
  deletedAt: null,
};

const baseProps = {
  dealId: 'deal-1',
  notes: [note],
  notesLoading: false,
  notesFilter: 'active' as const,
  noteDraft: '',
  noteIsImportant: false,
  notesError: null,
  notesAction: null,
  noteAttachments: [],
  noteAttachmentsUploading: false,
  onSetFilter: vi.fn(),
  onSetDraft: vi.fn(),
  onToggleImportant: vi.fn(),
  onAddNote: vi.fn(),
  onAttachNoteFile: vi.fn(),
  onRemoveNoteAttachment: vi.fn(),
  onArchiveNote: vi.fn(),
  onRestoreNote: vi.fn(),
};

describe('DealNotesSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => vi.useRealTimers());

  it('приглушает старые заметки с учётом даты создания и важности', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const now = new Date(2026, 3, 30, 12);
    vi.setSystemTime(now);

    const old = {
      ...note,
      id: 'old',
      body: 'Старая заметка',
      createdAt: new Date(2026, 1, 27, 23, 59).toISOString(),
      updatedAt: now.toISOString(),
    };
    const notes = [
      old,
      { ...old, id: 'important', body: 'Важная старая заметка', isImportant: true },
      {
        ...note,
        id: 'boundary',
        body: 'Заметка на границе',
        createdAt: new Date(2026, 1, 28).toISOString(),
      },
      {
        ...note,
        id: 'recent',
        body: 'Свежая заметка',
        createdAt: new Date(2026, 2, 1).toISOString(),
        isImportant: true,
      },
      { ...note, id: 'invalid', body: 'Заметка без даты', createdAt: '' },
    ];

    const { rerender } = render(<DealNotesSection {...baseProps} notes={notes} />);

    expect(screen.getByText('Старая заметка').closest('article')).toHaveClass('bg-amber-50/50');
    expect(screen.getByText('Важная старая заметка').closest('article')).toHaveClass(
      'bg-rose-50/50',
    );
    expect(screen.getByText('Заметка на границе').closest('article')).toHaveClass('bg-amber-50');
    expect(screen.getByText('Свежая заметка').closest('article')).toHaveClass('bg-rose-50');
    expect(screen.getByText('Заметка без даты').closest('article')).toHaveClass('bg-amber-50');

    rerender(
      <DealNotesSection
        {...baseProps}
        notes={[{ ...old, deletedAt: now.toISOString() }]}
        notesFilter="archived"
      />,
    );
    expect(screen.getByRole('article')).toHaveClass('bg-amber-50/50');
    fireEvent.click(screen.getByRole('button', { name: 'Восстановить' }));
    expect(baseProps.onRestoreNote).toHaveBeenCalledWith(old.id);
  });

  it('renders filters, note modal and invokes handlers', () => {
    render(<DealNotesSection {...baseProps} />);

    const noteLink = screen.getByRole('link', { name: 'bampadu.ru/form' });
    expect(noteLink).toHaveAttribute('href', 'https://bampadu.ru/form');
    expect(noteLink).toHaveAttribute('target', '_blank');

    fireEvent.click(screen.getByRole('button', { name: 'Активные' }));
    expect(baseProps.onSetFilter).toHaveBeenCalledWith('active');

    fireEvent.click(screen.getByRole('button', { name: 'Добавить заметку' }));

    const dialog = screen.getByRole('dialog');

    fireEvent.change(screen.getByPlaceholderText('Заметка к сделке'), {
      target: { value: 'New note' },
    });
    expect(baseProps.onSetDraft).toHaveBeenCalledWith('New note');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Добавить заметку' }));
    expect(baseProps.onAddNote).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Удалить' }));
    expect(baseProps.onArchiveNote).toHaveBeenCalledWith(note.id);
  });

  it('shows restore action when archived', () => {
    render(
      <DealNotesSection {...baseProps} notes={[]} notesFilter="archived" notesAction={null} />,
    );

    expect(screen.getByText('Заметок не найдено.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Показать удаленные заметки' }));
    expect(baseProps.onSetFilter).toHaveBeenCalledWith('archived');
  });

  it('keeps the note form compact when an attachment is present', () => {
    const attachment: DriveFile = {
      id: 'file-1',
      name: 'document.pdf',
      mimeType: 'application/pdf',
      size: 123,
      createdAt: '2025-01-01T00:00:00Z',
      modifiedAt: '2025-01-01T00:00:00Z',
      webViewLink: 'https://example.com/document.pdf',
      isFolder: false,
    };

    render(<DealNotesSection {...baseProps} noteAttachments={[attachment]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Добавить заметку' }));

    const dialog = screen.getByRole('dialog', { name: 'Новая заметка' });
    const textarea = within(dialog).getByPlaceholderText('Заметка к сделке');
    const dropArea = within(dialog).getByText('Нажмите или перетащите файл сюда').parentElement
      ?.parentElement;

    expect(textarea).toHaveAttribute('rows', '4');
    expect(within(dialog).getByText('Вложения: 1')).toBeInTheDocument();
    expect(dropArea?.className).toContain('p-3');
    expect(within(dialog).getByRole('button', { name: 'Отмена' })).toBeEnabled();
    expect(within(dialog).getByRole('button', { name: 'Добавить заметку' })).toBeEnabled();
  });
});
