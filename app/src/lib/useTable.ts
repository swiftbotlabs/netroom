import { useCallback, useEffect, useState } from 'react';
import { look, TableError, type Card, type Invite } from './invite';

const EVERY = 3_000;
/** Nobody waits this long with the page in front of them. A look at the page starts it again. */
const GIVE_UP = 30 * 60_000;

/** The firms at a table, looked up again every few seconds while the page is in view. */
export function useTable(invite: Invite | undefined) {
  const [cards, setCards] = useState<Card[]>();
  const [problem, setProblem] = useState<TableError>();
  const { id, key } = invite ?? {};

  const refresh = useCallback(async () => {
    if (!id || !key) return;
    try {
      setCards(await look({ id, key }));
      setProblem(undefined);
    } catch (error) {
      setProblem(error as TableError);
    }
  }, [id, key]);

  const gone = problem?.gone;
  useEffect(() => {
    setCards(undefined);
    setProblem(undefined);
  }, [id]);
  useEffect(() => {
    if (!id || gone) return;
    let since = Date.now();
    void refresh();
    const timer = setInterval(() => document.visibilityState === 'visible' && Date.now() - since < GIVE_UP && void refresh(), EVERY);
    const back = () => (since = Date.now());
    document.addEventListener('visibilitychange', back);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', back);
    };
  }, [id, gone, refresh]);

  return { cards, problem, refresh, setCards };
}
