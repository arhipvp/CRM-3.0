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

function ElapsedTime({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  return (
    <span className="font-mono tabular-nums" role="timer">
      {String(Math.floor(seconds / 60)).padStart(2, '0')}:{String(seconds % 60).padStart(2, '0')}
    </span>
  );
}

export function PolicyRecognitionStatus({ progress }: { progress?: RecognitionProgress }) {
  if (!progress) return null;
  const { stage, since, requiresReview, reviewReason, openDraft } = progress;
  const pending = stage !== 'failed' && stage !== 'completed';
  const ready = stage === 'completed';
  return (
    <div
      className={`my-2 flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-xs font-semibold ${
        requiresReview
          ? 'border-amber-200 bg-amber-50 text-amber-900'
          : 'border-sky-200 bg-sky-50 text-sky-900'
      }`}
    >
      {pending && <span className="ui-loading-spinner-sm" aria-hidden="true" />}
      <span role="status">
        {requiresReview ? 'Черновик требует ручной проверки' : stages[stage]}
      </span>
      {progress.recovered && ready && (
        <span className="font-normal">Ответ восстановлен из журнала Polza.ai.</span>
      )}
      {!progress.recovered && requiresReview && reviewReason && (
        <span className="font-normal">
          {reviewReason === 'timeout'
            ? 'Истекло время ожидания ответа ИИ.'
            : 'Не удалось получить подтверждение от ИИ.'}
        </span>
      )}
      {pending && Number.isFinite(since) && <ElapsedTime since={since} />}
      {openDraft && (
        <Button type="button" onClick={openDraft} size="sm" variant="secondary">
          {ready ? 'Открыть черновик' : 'Открыть журнал'}
        </Button>
      )}
    </div>
  );
}
