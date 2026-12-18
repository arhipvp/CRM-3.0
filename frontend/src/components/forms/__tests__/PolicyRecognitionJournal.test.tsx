import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APIError } from '../../../api/request';
import { fetchPolicyRecognitionEvents } from '../../../api/policies';
import { copyToClipboard } from '../../../utils/clipboard';
import { PolicyRecognitionJournal } from '../PolicyRecognitionJournal';

vi.mock('../../../api/policies', () => ({ fetchPolicyRecognitionEvents: vi.fn() }));
vi.mock('../../../utils/clipboard', () => ({ copyToClipboard: vi.fn(async () => true) }));
const read = vi.mocked(fetchPolicyRecognitionEvents);
const props = {
  stage: 'extracting',
  since: Date.now(),
  expanded: false,
  onToggleExpanded: vi.fn(),
};
const event = (id: number, kind: string, data: Record<string, unknown>) => ({
  id,
  kind,
  data,
  created_at: new Date().toISOString(),
});
const tick = (ms = 0) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

describe('PolicyRecognitionJournal', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    read.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads the next page immediately, follows the cursor, joins and copies only visible text', async () => {
    read
      .mockResolvedValueOnce({
        events: [
          event(1, 'request', {
            model: 'test',
            messages: [{ role: 'system', content: 'Инструкция' }],
          }),
        ],
        next_after: 1,
        has_more: true,
        status: 'running',
      })
      .mockResolvedValueOnce({
        events: [event(2, 'response_delta', { text: '{"полис":' })],
        next_after: 2,
        has_more: false,
        status: 'running',
      })
      .mockResolvedValueOnce({
        events: [
          event(3, 'response_delta', { text: '1}' }),
          event(4, 'response_end', {
            duration_ms: 1400,
            status: 'success',
            first_token_ms: 250,
            usage: { total_tokens: 90, prompt_tokens: 60, completion_tokens: 30 },
          }),
        ],
        next_after: 4,
        has_more: false,
        status: 'succeeded',
      });
    render(<PolicyRecognitionJournal {...props} jobId="one" />);
    await tick(1);
    expect(screen.getByText('{"полис":')).toBeVisible();
    expect(screen.queryByText('Инструкция')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Системная инструкция' }));
    expect(screen.getByText('Инструкция')).toBeVisible();
    await tick(1000);
    expect(screen.getByText('{"полис":1}')).toBeVisible();
    expect(screen.getByText(/Токенов 90/)).toBeVisible();
    fireEvent.click(screen.getAllByRole('button', { name: 'Копировать' }).at(-1)!);
    await tick(10000);
    expect(copyToClipboard).toHaveBeenCalledWith('{"полис":1}');
    expect(read.mock.calls.map((call) => call[1])).toEqual([0, 1, 2]);
  });

  it.each(['extracting', 'verifying'])(
    'keeps the recovered %s answer separate from the interrupted response',
    async (stage) => {
      const text = '{"полис":1}';
      read.mockResolvedValueOnce({
        events: [
          event(1, 'response_delta', { text: '{"полис":' }),
          event(2, 'stage', { stage: 'recovering' }),
          event(3, 'recovered', { stage, text }),
        ],
        next_after: 3,
        has_more: false,
        status: 'succeeded',
      });
      render(<PolicyRecognitionJournal {...props} jobId="one" stage="completed" />);
      await tick();
      expect(screen.getByText('Восстановление ответа')).toBeVisible();
      expect(screen.getByText('{"полис":')).toBeVisible();
      expect(screen.getByText(text)).toBeVisible();
      expect(
        screen.getByRole('button', {
          name:
            stage === 'verifying'
              ? 'Ответ самопроверки из журнала Polza.ai'
              : 'Первичный ответ из журнала Polza.ai',
        }),
      ).toBeVisible();
      fireEvent.click(screen.getAllByRole('button', { name: 'Копировать' }).at(-1)!);
      await tick();
      expect(copyToClipboard).toHaveBeenLastCalledWith(text);
    },
  );

  it('shows a stalled connection, reconnects and clears content on access loss', async () => {
    const request = event(7, 'request', { model: 'Qwen', messages: [] });
    request.created_at = new Date(Date.now() - 31000).toISOString();
    request.data.deadline_at = new Date(Date.now() + 269000).toISOString();
    read
      .mockResolvedValueOnce({
        events: [request],
        next_after: 7,
        has_more: false,
        status: 'running',
      })
      .mockRejectedValueOnce(new TypeError())
      .mockRejectedValueOnce(new APIError('access', 404, '/events'));
    render(<PolicyRecognitionJournal {...props} jobId="one" />);
    await tick();
    expect(screen.getByText('Осталось 04:29')).toBeVisible();
    expect(screen.getByText(/Ожидание ответа Polza/)).toBeVisible();
    await tick(1000);
    expect(screen.getByText(/Потеряна связь/)).toBeVisible();
    await tick(3000);
    expect(screen.getByText(/Журнал недоступен/)).toBeVisible();
    expect(screen.queryByText('Qwen')).toBeNull();
    expect(read.mock.calls.map((call) => call[1])).toEqual([0, 7, 7]);
  });

  it('aborts the old journal when switching jobs', async () => {
    read.mockResolvedValue({
      events: [event(9, 'warning', { message: 'Ошибка файла' })],
      next_after: 9,
      has_more: false,
      status: 'failed',
    });
    const { rerender } = render(<PolicyRecognitionJournal {...props} jobId="old" />);
    await tick();
    expect(screen.getByText('Ошибка файла')).toBeVisible();
    rerender(<PolicyRecognitionJournal {...props} stage="uploading" />);
    expect(read.mock.calls[0][2].aborted).toBe(true);
    expect(screen.queryByText('Ошибка файла')).toBeNull();
    expect(screen.getByText('Загрузка файлов')).toBeVisible();
  });
});
