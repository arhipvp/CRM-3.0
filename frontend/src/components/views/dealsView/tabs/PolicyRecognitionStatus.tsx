import { useEffect, useState } from 'react';
import { Button } from '../../../common/Button';
import type { RecognitionProgress } from '../hooks/usePolicyRecognition';

const stages = {
  uploading: 'Загрузка файлов',
  queued: 'Ожидание обработки',
  preparing: 'Подготовка документов',
  extracting: 'Распознавание полиса',
  verifying: 'Самопроверка данных',
  recovering: 'Восстановление ответа',
  completed: 'Черновик полиса готов',
  failed: 'Не удалось распознать полис',
};

function RecognitionTime({ since, deadlineAt }: { since: number; deadlineAt?: string | null }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const deadline = Date.parse(deadlineAt ?? '');
  const countdown = Number.isFinite(deadline);
  const seconds = Math.max(0, Math.floor((countdown ? deadline - now : now - since) / 1000));
  return (
    <span className="font-mono tabular-nums" role="timer">
      {countdown && 'Осталось '}
      {String(Math.floor(seconds / 60)).padStart(2, '0')}:{String(seconds % 60).padStart(2, '0')}
    </span>
  );
}

export function PolicyRecognitionStatus({ progress }: { progress?: RecognitionProgress }) {
  if (!progress) return null;
  const { stage, since, deadlineAt, openDraft } = progress;
  const pending = stage !== 'failed' && stage !== 'completed';
  const ready = stage === 'completed';
  return (
    <div className="my-2 flex flex-wrap items-center gap-2 rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-xs font-semibold text-sky-900">
      {pending && <span className="ui-loading-spinner-sm" aria-hidden="true" />}
      <span role="status">{stages[stage]}</span>
      {progress.recovered && ready && (
        <span className="font-normal">Ответ восстановлен из журнала Polza.ai.</span>
      )}
      {pending && Number.isFinite(since) && (
        <RecognitionTime since={since} deadlineAt={deadlineAt} />
      )}
      {openDraft && (
        <Button type="button" onClick={openDraft} size="sm" variant="secondary">
          {ready ? 'Открыть черновик' : 'Открыть журнал'}
        </Button>
      )}
    </div>
  );
}
