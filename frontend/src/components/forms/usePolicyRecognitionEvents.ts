import { useEffect, useState } from 'react';
import { fetchPolicyRecognitionEvents, type PolicyRecognitionEvent } from '../../api/policies';
import { APIError } from '../../api/request';

export function usePolicyRecognitionEvents(jobId?: string) {
  const [events, setEvents] = useState<PolicyRecognitionEvent[]>([]);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (!jobId) return;
    let cursor = 0;
    let timer: number | undefined;
    const controller = new AbortController();
    const { signal } = controller;

    async function read(id: string) {
      try {
        const page = await fetchPolicyRecognitionEvents(id, cursor, signal);
        if (signal.aborted) return;
        setNotice('');
        if (page.events.length) {
          setEvents((previous) => previous.concat(page.events));
          cursor = page.next_after;
        }
        if (page.has_more || page.status === 'running' || page.status === 'queued') {
          timer = window.setTimeout(() => void read(id), page.has_more ? 0 : 1000);
        }
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof APIError && [401, 403, 404].includes(error.status)) {
          setEvents([]);
          setNotice('Журнал недоступен. Проверьте права доступа и срок хранения.');
          return;
        }
        setNotice('Потеряна связь с журналом. Подключаемся повторно…');
        timer = window.setTimeout(() => void read(id), 3000);
      }
    }

    void read(jobId);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [jobId]);
  return { events, notice };
}
