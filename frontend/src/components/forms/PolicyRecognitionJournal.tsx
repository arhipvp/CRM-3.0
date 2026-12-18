import { useEffect, useMemo, useRef, useState } from 'react';
import type { PolicyRecognitionEvent } from '../../api/policies';
import { copyToClipboard } from '../../utils/clipboard';
import { usePolicyRecognitionEvents } from './usePolicyRecognitionEvents';

interface JournalProps {
  jobId?: string;
  stage: string;
  since: number;
  deadlineAt?: string | null;
  error?: string | null;
  expanded: boolean;
  onToggleExpanded: () => void;
}

const stages: Record<string, string> = {
  uploading: 'Загрузка файлов',
  queued: 'Ожидание обработки',
  preparing: 'Подготовка документов',
  extracting: 'Распознавание полиса',
  verifying: 'Самопроверка данных',
  recovering: 'Восстановление ответа',
  completed: 'Черновик готов',
  failed: 'Ошибка распознавания',
};

function duration(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return [Math.floor(seconds / 60), seconds % 60].map((n) => String(n).padStart(2, '0')).join(':');
}

function time(iso: string) {
  return new Date(iso).toLocaleTimeString('ru-RU');
}

function groupEvents(events: PolicyRecognitionEvent[]) {
  const rows: PolicyRecognitionEvent[] = [];
  let response: PolicyRecognitionEvent | undefined;
  let lastData: string | undefined;
  let model = '';
  let deadline: string | undefined;
  let stageRow: PolicyRecognitionEvent | undefined;
  let startedAt: string | undefined;
  for (const event of events) {
    const { kind, data } = event;
    if (kind === 'stage' || kind === 'result') {
      if (stageRow) {
        stageRow.data.duration = duration(
          Date.parse(event.created_at) - Date.parse(stageRow.created_at),
        );
      }
      if (kind === 'stage') {
        if (data.stage === 'recovering') {
          lastData = undefined;
          response = undefined;
        }
        if (data.stage === 'preparing') startedAt = event.created_at;
        stageRow = { ...event, data: { ...data } };
        rows.push(stageRow);
        continue;
      }
    }
    if (kind === 'request') {
      if (typeof data.deadline_at === 'string') deadline = data.deadline_at;
      model = String(data.model ?? '');
      response = undefined;
      lastData = event.created_at;
    }
    if (kind === 'response_delta') {
      if (!response) {
        response = { ...event, data: { text: '' } };
        rows.push(response);
      }
      response.data.text = String(response.data.text) + String(data.text ?? '');
      lastData = event.created_at;
      continue;
    }
    if (kind === 'response_end' || kind === 'recovered') {
      response = undefined;
      lastData = undefined;
    }
    rows.push(event);
  }
  return {
    rows,
    model,
    lastData,
    deadline,
    startedAt,
    received: String(response?.data.text ?? '').length,
  };
}

function TextBlock({ label, text, live = false }: { label: string; text: string; live?: boolean }) {
  const [copied, setCopied] = useState('');
  const [open, setOpen] = useState(live);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(''), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    setCopied((await copyToClipboard(text)) ? 'Скопировано' : 'Не удалось скопировать');
  };
  return (
    <div className="mt-1 overflow-hidden rounded-lg border border-slate-200 bg-white">
      <div className="flex items-center justify-between gap-2 px-2 py-1.5">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex-1 text-left font-semibold text-slate-800"
        >
          <span aria-hidden="true">{open ? '▾' : '▸'} </span>
          {label}
        </button>
        <button
          type="button"
          onClick={() => void copy()}
          className="text-xs text-sky-700 hover:underline"
        >
          {copied || 'Копировать'}
        </button>
      </div>
      {open && (
        <pre className="whitespace-pre-wrap break-words border-t border-slate-100 p-2 font-mono text-xs leading-5 text-slate-800 [overflow-wrap:anywhere]">
          {text}
        </pre>
      )}
    </div>
  );
}

function Entry({ event }: { event: PolicyRecognitionEvent }) {
  const { kind, data } = event;
  if (kind === 'stage')
    return (
      <div className="flex items-center justify-between border-l-2 border-sky-500 pl-2">
        <strong>
          {stages[String(data.stage)]} {data.files ? '· Файлов ' + String(data.files) : ''}
        </strong>
        {typeof data.duration === 'string' && (
          <span className="font-mono text-slate-500">{data.duration}</span>
        )}
      </div>
    );
  if (kind === 'recovered') {
    return (
      <TextBlock
        live
        label={
          data.stage === 'verifying'
            ? 'Ответ самопроверки из журнала Polza.ai'
            : 'Первичный ответ из журнала Polza.ai'
        }
        text={String(data.text ?? '')}
      />
    );
  }
  if (kind === 'request') {
    const { messages, ...options } = data;
    const roles: Record<string, string> = {
      system: 'Системная инструкция',
      user: 'Текст запроса',
      assistant: 'Первичный ответ',
    };
    return (
      <>
        <strong>Запрос к Polza.ai</strong>
        <TextBlock label="Параметры запроса" text={JSON.stringify(options, null, 2)} />
        {Array.isArray(messages) &&
          messages.map(({ role, content }, index) => (
            <TextBlock
              key={index}
              label={roles[role] ?? role}
              text={typeof content === 'string' ? content : JSON.stringify(content, null, 2)}
            />
          ))}
      </>
    );
  }
  if (kind === 'response_delta') {
    const text = String(data.text);
    return (
      <TextBlock
        live
        label={`Ответ модели · ${text.length.toLocaleString('ru-RU')} симв.`}
        text={text}
      />
    );
  }
  if (kind === 'response_end') {
    const usage = data.usage as Record<string, number> | undefined;
    return (
      <div>
        <div>
          {data.status === 'success' ? 'Ответ получен' : 'Получение ответа прервано'} ·{' '}
          {duration(Number(data.duration_ms))}
        </div>
        {typeof data.first_token_ms === 'number' && (
          <div>Первый фрагмент через {(data.first_token_ms / 1000).toFixed(1)} с</div>
        )}
        {usage?.total_tokens != null && (
          <div>
            Токенов {usage.total_tokens} · вход {usage.prompt_tokens} · выход{' '}
            {usage.completion_tokens}
          </div>
        )}
      </div>
    );
  }
  if (kind === 'result')
    return <TextBlock label="Результат обработки" text={JSON.stringify(data, null, 2)} />;
  const { message, ...details } = data;
  return (
    <>
      <span className={kind === 'warning' ? 'font-medium text-amber-800' : ''}>
        {String(message ?? kind)}
      </span>
      {typeof data.characters === 'number' && (
        <div>Извлечено символов — {data.characters.toLocaleString('ru-RU')}</div>
      )}
      {Object.keys(details).length > 0 && (
        <TextBlock label="Подробности" text={JSON.stringify(details, null, 2)} />
      )}
    </>
  );
}

function Journal({
  jobId,
  stage,
  since,
  deadlineAt,
  error,
  expanded,
  onToggleExpanded,
}: JournalProps) {
  const { events, notice } = usePolicyRecognitionEvents(jobId);
  const { rows, model, lastData, deadline, startedAt, received } = useMemo(
    () => groupEvents(events),
    [events],
  );
  const feed = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);
  const [now, setNow] = useState(Date.now);
  const done = stage === 'completed' || stage === 'failed';
  useEffect(() => {
    if (done) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [done]);
  useEffect(() => {
    const list = feed.current;
    if (following && list) list.scrollTop = list.scrollHeight;
  }, [following, rows, error, expanded]);
  const idle =
    lastData && !done && stage !== 'recovering'
      ? Math.max(0, Math.floor((now - Date.parse(lastData)) / 1000))
      : null;
  const expires = Date.parse(deadlineAt || deadline || '');
  const start = startedAt ? Date.parse(startedAt) : since;
  const end = done && events.length ? Date.parse(events[events.length - 1].created_at) : now;
  return (
    <section
      aria-label="Журнал распознавания"
      className="flex h-full min-h-0 min-w-0 flex-col bg-slate-50 text-sm text-slate-700"
    >
      <div className="space-y-1 border-b border-slate-200 bg-white px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold text-slate-900">Журнал распознавания</h3>
          <button
            type="button"
            className={`text-xs font-medium text-sky-700 hover:underline ${expanded ? '' : 'hidden lg:inline'}`}
            onClick={onToggleExpanded}
          >
            {expanded ? 'К форме' : 'На всю ширину'}
          </button>
        </div>
        <div className="flex flex-wrap justify-between gap-1">
          <span role="status" className={stage === 'failed' ? 'text-rose-700' : 'text-sky-800'}>
            {stages[stage] ?? stage}
          </span>
          <span className="font-mono text-xs tabular-nums">
            {Number.isFinite(expires) && !done
              ? 'Осталось ' + duration(expires - now)
              : duration(end - start)}
          </span>
        </div>
        {model && <div className="text-xs text-slate-500">{model}</div>}
        {idle !== null && (
          <p className={idle >= 30 ? 'font-semibold text-amber-800' : 'text-xs text-slate-500'}>
            {idle >= 30 ? 'Ожидание ответа Polza.ai. ' : ''}
            {received
              ? `Получено ${received.toLocaleString('ru-RU')} симв. · обновлено ${idle} с назад`
              : `Ожидаем первый фрагмент · ${idle} с`}
          </p>
        )}
        {notice && (
          <p role="alert" className="text-amber-800">
            {notice}
          </p>
        )}
      </div>
      <div
        ref={feed}
        tabIndex={0}
        aria-label="История обработки"
        onScroll={(e) => {
          const list = e.currentTarget;
          setFollowing(list.scrollHeight - list.clientHeight - list.scrollTop < 24);
        }}
        className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-3 [overflow-anchor:none]"
      >
        {rows.map((event) => (
          <div key={event.id} className="min-w-0 break-words text-xs leading-5">
            <time
              className="block font-mono text-[11px] text-slate-500"
              dateTime={event.created_at}
            >
              {time(event.created_at)}
            </time>
            <Entry event={event} />
          </div>
        ))}
        {!rows.length && !done && !notice && (
          <p className="text-xs text-slate-500">
            {stage === 'uploading' ? 'Передаём документы в сделку…' : 'Ожидаем события обработки…'}
          </p>
        )}
        {error && (
          <div
            role="alert"
            className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-rose-800"
          >
            {error}
          </div>
        )}
      </div>
      {!following && (
        <button
          type="button"
          className="border-t bg-white py-2 text-sky-700"
          onClick={() => setFollowing(true)}
        >
          К последним событиям ↓
        </button>
      )}
    </section>
  );
}

export function PolicyRecognitionJournal(props: JournalProps) {
  return <Journal key={props.jobId ?? 'upload'} {...props} />;
}
