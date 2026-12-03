// "Navigation after save" (spec §7.5): a form returns to the screen it was opened from.
import { useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

/** Returns to the previous screen, or to `fallback` when the form was opened directly. */
export function useGoBack(fallback: string): () => void {
  const navigate = useNavigate();
  const location = useLocation();
  return useCallback(() => {
    // HashRouter keeps an index in history.state; 0 means this is the first entry.
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (idx > 0 && location.key !== 'default') navigate(-1);
    else navigate(fallback, { replace: true });
  }, [navigate, location.key, fallback]);
}
