import { useEffect, useRef, useState } from 'react';
import { subscribeToast } from '../lib/toast';

export function Snackbar() {
  const [message, setMessage] = useState('');
  const [show, setShow] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () =>
      subscribeToast((next) => {
        setMessage(next);
        setShow(true);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setShow(false), 2600);
      }),
    [],
  );

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  return (
    <div className={`snackbar${show ? ' show' : ''}`} role="status" aria-live="polite">
      {message}
    </div>
  );
}
