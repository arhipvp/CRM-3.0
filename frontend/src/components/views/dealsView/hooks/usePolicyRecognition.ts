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
}

export interface RecognitionProgress {
  stage: Recognition['stage'];
  since: number;
  requiresReview?: boolean;
  reviewReason?: 'timeout' | 'unavailable';
  openDraft?: () => void;
}

type Completion = (result: PolicyRecognitionPayload, context?: PolicyRecognitionContext) => void;

export function usePolicyRecognition(
  dealId: string | undefined,
  userId: string | undefined,
  onComplete: Completion,
) {
  const [recognition, setRecognition] = useState<Recognition>();
  const [message, setMessage] = useState<string | null>(null);
  const active = useRef<AbortController | null>(null);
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

  const openDraft = useCallback(
    (result: PolicyRecognitionPayload, jobId: string) => {
      completion.current(result, {
        jobId,
        requiresReview: result.verification?.status === 'unverified',
        onSaved: () => markSaved(jobId),
      });
    },
    [markSaved],
  );

  const follow = useCallback(
    async function followJob(
      signal: AbortSignal,
      job: PolicyRecognitionJob,
      autoOpen = false,
      retries = 0,
    ) {
      if (signal.aborted) return;
      const state = {
        since: Date.parse(job.created_at),
        jobId: job.id,
        stage: job.stage,
      };
      busy.current = job.status === 'queued' || job.status === 'running';
      if (busy.current) {
        setRecognition(state);
        timer.current = window.setTimeout(async () => {
          try {
            const next = await fetchPolicyRecognitionJob(job.id, signal);
            await followJob(signal, next, autoOpen);
          } catch (error) {
            if (signal.aborted) return;
            if (isTemporaryError(error) && retries < MAX_READ_RETRIES) {
              await followJob(signal, job, autoOpen, retries + 1);
              return;
            }
            busy.current = false;
            setRecognition(undefined);
            setMessage(
              formatErrorMessage(error, 'Не удалось проверить статус. Откройте сделку повторно.'),
            );
          }
        }, POLL_INTERVAL);
        return;
      }
      if (job.status === 'failed' || !job.result) {
        setRecognition(undefined);
        setMessage(job.error || 'Не удалось распознать полис.');
        return;
      }
      try {
        if (localStorage.getItem(savedKey) === job.id) {
          setRecognition(undefined);
          return;
        }
      } catch {
        // A failure to access storage must not block opening the draft.
      }
      setRecognition({ ...state, result: job.result });
      if (autoOpen) openDraft(job.result, job.id);
    },
    [openDraft, savedKey],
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
        if (typeof source === 'function') setRecognition({ stage: 'uploading', since });
        const fileIds = typeof source === 'function' ? await source(signal) : source;
        if (signal.aborted) return;
        setRecognition({ stage: 'queued', since });
        const response = await recognizeDealPolicies(dealId, fileIds);
        if (signal.aborted) return;
        if ('results' in response) {
          busy.current = false;
          setRecognition({ stage: 'completed', since, result: response });
          completion.current(response);
        } else {
          await follow(signal, response, true);
        }
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof APIError && error.status === 409) {
          const job = await fetchLatestPolicyRecognition(dealId, signal).catch(() => null);
          if (signal.aborted) return;
          if (job) {
            setMessage('Другие файлы уже обрабатываются. Новое распознавание не запущено.');
            await follow(signal, job);
            return;
          }
        }
        busy.current = false;
        setRecognition(undefined);
        setMessage(formatErrorMessage(error, 'Не удалось загрузить и распознать документы.'));
      }
    },
    [dealId, follow, stop],
  );

  const results = recognition?.result?.results ?? [];
  const canOpen = results.some((result) => result.status === 'parsed' && result.data);
  const progress: RecognitionProgress | undefined =
    recognition && (!recognition.result || canOpen)
      ? {
          stage: recognition.stage,
          since: recognition.since,
          requiresReview: recognition.result?.verification?.status === 'unverified',
          reviewReason: recognition.result?.verification?.reason,
          openDraft:
            recognition.jobId && canOpen
              ? () => openDraft(recognition.result!, recognition.jobId!)
              : undefined,
        }
      : undefined;
  return {
    progress,
    isRecognizing: Boolean(recognition && !recognition.result),
    results,
    message,
    setMessage,
    start,
  };
}
