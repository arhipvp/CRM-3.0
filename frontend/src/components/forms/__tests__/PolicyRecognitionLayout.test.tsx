import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { PolicyRecognitionContext } from '../../../types';
import { PolicyRecognitionLayout } from '../PolicyRecognitionLayout';

vi.mock('../PolicyRecognitionJournal', () => ({
  PolicyRecognitionJournal: ({ onToggleExpanded }: { onToggleExpanded: () => void }) => (
    <button onClick={onToggleExpanded}>Развернуть журнал</button>
  ),
}));

it('locks editing and submitting until completion, then keeps changes when toggling the journal', () => {
  const submit = vi.fn();
  const context = {
    session: new AbortController().signal,
    open: true,
    since: Date.now(),
    requiresReview: false,
    onSaved: vi.fn(),
  };
  const form = (stage: PolicyRecognitionContext['stage']) => (
    <PolicyRecognitionLayout context={{ ...context, stage, recovered: stage === 'completed' }}>
      <form onSubmit={submit}>
        <input aria-label="Номер" />
        <button type="submit">Сохранить</button>
      </form>
    </PolicyRecognitionLayout>
  );
  const { rerender } = render(form('extracting'));
  const input = screen.getByLabelText('Номер');
  expect(input).toBeDisabled();
  fireEvent.submit(input.closest('form')!);
  expect(submit).not.toHaveBeenCalled();
  rerender(form('recovering'));
  expect(input).toBeDisabled();
  rerender(form('completed'));
  expect(screen.getByText(/Ответ восстановлен из журнала Polza.ai/)).toBeVisible();
  expect(input).toBeEnabled();
  fireEvent.change(input, { target: { value: 'ABC' } });
  fireEvent.click(screen.getByText(/Открыть журнал/));
  fireEvent.click(screen.getByText('Развернуть журнал'));
  fireEvent.click(screen.getByText(/Свернуть журнал/));
  expect(screen.getByLabelText('Номер')).toHaveValue('ABC');
  rerender(form('failed'));
  expect(input).toBeEnabled();
  expect(screen.getByRole('alert')).toHaveTextContent('Заполните полис вручную');
});
