import { useCallback, useEffect, useRef, useState } from 'react';

import {
  APIError,
  fetchLatestPolicyRecognition,
  fetchPolicyRecognitionJob,
  recognizeDealPolicies,
} from '../../../../api';
import type {
  PolicyRecognitionContext,
  PolicyRecognitionJob,
  PolicyRecognitionPayload,
} from '../../../../types';
import { formatErrorMessage } from '../../../../utils/formatErrorMessage';

const POLL_INTERVAL = 2000;
const MAX_READ_RETRIES = 2;

const isTemporaryError = (error: unknown) =>
  error instanceof TypeError ||
  (error instanceof APIError &&
    (error.status >= 500 || error.status === 429 || error.status === 408));

interface Recognition {
  stage: PolicyRecognitionJob['stage'] | 'uploading';
  since: number;
  jobId?: string;
  result?: PolicyRecognitionPayload;
  error?: string;
}

export interface RecognitionProgress {
  stage: Recognition['stage'];
  since: number;
  requiresReview?: boolean;
  recovered?: boolean;
  reviewReason?: NonNullable<PolicyRecognitionPayload['verification']>['reason'];
  openDraft?: () => void;
}

type Completion = (result: PolicyRecognitionPayload, context: PolicyRecognitionContext) => void;

export function usePolicyRecognition(
  dealId: string | undefined,
  userId: string | undefined,
  onComplete: Completion,
) {
  const [recognition, setRecognition] = useState<Recognition>();
  const [message, setMessage] = useState<string | null>(null);
  const active = useRef<AbortController | null>(null);
  const observed = useRef<AbortSignal | null>(null);
  const busy = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const savedKey = `policy-recognition-saved:${userId}:${dealId}`;
  const completion = useRef(onComplete);
  useEffect(() => {
    completion.current = onComplete;
  }, [onComplete]);

  const stop = useCallback(() => {
    active.current?.abort();
    window.clearTimeout(timer.current);
    busy.current = false;
  }, []);

  const markSaved = useCallback(
    (jobId: string) => {
      try {
        localStorage.setItem(savedKey, jobId);
      } catch {
        // Private browsing may disable storage. Keep the saved state in this tab.
      }
      setRecognition((current) => (current?.jobId === jobId ? undefined : current));
    },
    [savedKey],
  );

  // Only a user action can open a modal. Later snapshots update that session in place.
  const publish = useCallback(
    (state: Recognition, open = false) => {
      const session = active.current?.signal;
      if (!session || session.aborted) return;
      if (open) observed.current = session;
      if (session !== observed.current) return;
      const { result, jobId, ...progress } = state;
      completion.current(result ?? { results: [] }, {
        ...progress,
        session,
        open,
        jobId,
        recovered: result?.recovered,
        requiresReview: result?.verification?.status === 'unverified',
        onSaved: () => (jobId ? markSaved(jobId) : setRecognition(undefined)),
      });
    },
    [markSaved],
  );

  const update = useCallback(
    (state: Recognition, open = false) => {
      setRecognition(state);
      publish(state, open);
    },
    [publish],
  );

  const fail = useCallback(
    (state: Recognition, error: string) => {
      busy.current = false;
      setMessage(error);
      update({ ...state, stage: 'failed', error });
    },
    [update],
  );

  const follow = useCallback(
    async function followJob(signal: AbortSignal, job: PolicyRecognitionJob, retries = 0) {
      if (signal.aborted) return;
      const state = {
        since: Date.parse(job.created_at),
        jobId: job.id,
        stage: job.stage,
      };
      busy.current = job.status === 'queued' || job.status === 'running';
      if (busy.current) {
        update(state);
        timer.current = window.setTimeout(
          async () => {
            try {
              const next = await fetchPolicyRecognitionJob(job.id, signal);
              await followJob(signal, next);
            } catch (error) {
              if (signal.aborted) return;
              // The worker can still be processing a paid request while the browser is offline.
              // Keep the form locked until we know the actual outcome.
              if (isTemporaryError(error)) {
                await followJob(signal, job, retries + 1);
                return;
              }
              fail(
                state,
                formatErrorMessage(error, 'Не удалось проверить статус. Откройте сделку повторно.'),
              );
            }
          },
          retries > MAX_READ_RETRIES ? 10000 : POLL_INTERVAL,
        );
        return;
      }
      try {
        if (localStorage.getItem(savedKey) === job.id && observed.current !== signal) {
          setRecognition(undefined);
          return;
        }
      } catch {
        // A failure to access storage must not block opening the draft.
      }
      if (job.status === 'failed' || !job.result) {
        fail(state, job.error || 'Не удалось распознать полис.');
        return;
      }
      update({
        ...state,
        stage: job.result.results.some((item) => item.status === 'parsed' && item.data)
          ? 'completed'
          : 'failed',
        result: job.result,
      });
    },
    [fail, update, savedKey],
  );

  useEffect(() => {
    setRecognition(undefined);
    setMessage(null);
    if (!dealId) return;
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    const restore = async (retries = 0) => {
      try {
        const job = await fetchLatestPolicyRecognition(dealId, signal);
        if (job) await follow(signal, job);
      } catch (error) {
        if (signal.aborted || (error instanceof APIError && [403, 404].includes(error.status)))
          return;
        if (isTemporaryError(error) && retries < MAX_READ_RETRIES) {
          timer.current = window.setTimeout(() => void restore(retries + 1), POLL_INTERVAL);
          return;
        }
        setMessage('Не удалось проверить предыдущую попытку распознавания. Обновите страницу.');
      }
    };
    void restore();
    return stop;
  }, [dealId, follow, stop]);

  const start = useCallback(
    async (source: string[] | ((signal: AbortSignal) => Promise<string[]>)) => {
      if (!dealId || busy.current) return;
      stop();
      const controller = new AbortController();
      active.current = controller;
      const { signal } = controller;
      busy.current = true;
      setMessage(null);
      const since = Date.now();
      try {
        update({ stage: typeof source === 'function' ? 'uploading' : 'queued', since }, true);
        const fileIds = typeof source === 'function' ? await source(signal) : source;
        if (signal.aborted) return;
        if (typeof source === 'function') update({ stage: 'queued', since });
        const response = await recognizeDealPolicies(dealId, fileIds);
        if (signal.aborted) return;
        if ('results' in response) {
          busy.current = false;
          update({
            stage: response.results.some((item) => item.status === 'parsed' && item.data)
              ? 'completed'
              : 'failed',
            since,
            result: response,
          });
        } else {
          await follow(signal, response);
        }
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof APIError && error.status === 409) {
          const job = await fetchLatestPolicyRecognition(dealId, signal).catch(() => null);
          if (signal.aborted) return;
          if (job) {
            fail(
              { stage: 'failed', since },
              'Другие файлы уже обрабатываются. Новое распознавание не запущено.',
            );
            // Never replace a manual form with a draft from a different set of documents.
            observed.current = null;
            await follow(signal, job);
            return;
          }
        }
        fail(
          { stage: 'failed', since },
          formatErrorMessage(error, 'Не удалось загрузить и распознать документы.'),
        );
      }
    },
    [dealId, follow, stop, update, fail],
  );

  const results = recognition?.result?.results ?? [];
  const progress: RecognitionProgress | undefined = recognition
    ? {
        stage: recognition.stage,
        since: recognition.since,
        recovered: recognition.result?.recovered,
        requiresReview: recognition.result?.verification?.status === 'unverified',
        reviewReason: recognition.result?.verification?.reason,
        openDraft: () => publish(recognition, true),
      }
    : undefined;
  return {
    progress,
    isRecognizing: Boolean(recognition && recognition.stage !== 'failed' && !recognition.result),
    results,
    message,
    setMessage,
    start,
  };
}
