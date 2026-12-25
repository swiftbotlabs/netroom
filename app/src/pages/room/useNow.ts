import { useEffect, useState } from 'react';

const seconds = () => Math.floor(Date.now() / 1000);

/** The time in seconds, for "time left". */
export function useNow(every = 5_000) {
  const [now, setNow] = useState(seconds);
  useEffect(() => {
    const timer = setInterval(() => setNow(seconds()), every);
    return () => clearInterval(timer);
  }, [every]);
  return now;
}
