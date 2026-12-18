import { useState, type ReactNode } from 'react';
import type { PolicyRecognitionContext } from '../../types';
import { PolicyRecognitionJournal } from './PolicyRecognitionJournal';

interface Props {
  context?: PolicyRecognitionContext;
  children: ReactNode;
}

export function PolicyRecognitionLayout({ context, children }: Props) {
  const [expanded, setExpanded] = useState(false);
  const [showCompleted, setShowCompleted] = useState(false);
  const [mobilePanel, setMobilePanel] = useState<'form' | 'journal'>('journal');
  if (!context) return children;

  const { jobId, stage, since, error } = context;
  const completed = stage === 'completed';
  const locked = !completed && stage !== 'failed';
  const collapsed = completed && !showCompleted;
  const fullWidth = !collapsed && expanded;
  const formHidden = !collapsed && mobilePanel === 'journal';

  return (
    <div className="flex h-full min-h-0 flex-col">
      {completed && (
        <button
          type="button"
          className="border-b border-emerald-200 bg-emerald-50 px-5 py-3 text-left text-sm font-medium text-emerald-900"
          aria-expanded={!collapsed}
          onClick={() => {
            setShowCompleted(collapsed);
            setMobilePanel('journal');
            setExpanded(false);
          }}
        >
          {context.recovered
            ? 'Ответ восстановлен из журнала Polza.ai без повторного запроса'
            : 'Черновик готов'}{' '}
          · {collapsed ? 'Открыть журнал' : 'Свернуть журнал'}
        </button>
      )}
      {!collapsed && !fullWidth && (
        <div className="flex shrink-0 gap-1 border-b p-2 lg:hidden">
          {(['form', 'journal'] as const).map((panel) => (
            <button
              type="button"
              className="flex-1 rounded px-2 py-1 text-sm font-medium aria-pressed:bg-sky-100 aria-pressed:text-sky-900"
              key={panel}
              aria-pressed={mobilePanel === panel}
              onClick={() => setMobilePanel(panel)}
            >
              {panel === 'form' ? 'Полис' : 'Журнал'}
            </button>
          ))}
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        <div
          className={
            fullWidth
              ? 'hidden'
              : `min-h-0 min-w-0 flex-1 flex-col ${collapsed ? 'mx-auto max-w-3xl' : ''} ${formHidden ? 'hidden lg:flex' : 'flex'}`
          }
        >
          {stage === 'failed' && (
            <p
              className="border-b border-amber-200 bg-amber-50 px-5 py-3 text-sm text-amber-900"
              role="alert"
            >
              {error || 'Распознавание не удалось.'} Заполните полис вручную.
            </p>
          )}
          <fieldset
            className="min-h-0 min-w-0 flex-1 disabled:opacity-75"
            disabled={locked}
            inert={locked}
            onSubmitCapture={
              locked
                ? (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                  }
                : undefined
            }
          >
            {children}
          </fieldset>
        </div>
        <div
          className={
            collapsed
              ? 'hidden'
              : `min-h-0 min-w-0 border-slate-200 lg:border-l ${fullWidth ? 'flex-1' : 'w-full lg:w-[42%]'} ${mobilePanel === 'form' && !fullWidth ? 'hidden lg:block' : ''}`
          }
        >
          <PolicyRecognitionJournal
            jobId={jobId}
            stage={stage}
            since={since}
            deadlineAt={context.deadlineAt}
            error={error}
            expanded={fullWidth}
            onToggleExpanded={() => {
              if (fullWidth) setMobilePanel('form');
              setExpanded(!fullWidth);
            }}
          />
        </div>
      </div>
    </div>
  );
}
