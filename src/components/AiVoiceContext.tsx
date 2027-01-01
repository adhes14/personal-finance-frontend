import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

interface AiVoiceContextValue {
  isOpen: boolean;
  open: () => void;
  close: () => void;
}

const AiVoiceContext = createContext<AiVoiceContextValue | null>(null);

export function AiVoiceProvider({ children }: { children: ReactNode }) {
  const [isOpen, setIsOpen] = useState(false);

  const open = useCallback(() => {
    setIsOpen(true);
  }, []);

  const close = useCallback(() => {
    setIsOpen(false);
  }, []);

  const value = useMemo<AiVoiceContextValue>(
    () => ({
      isOpen,
      open,
      close,
    }),
    [isOpen, open, close],
  );

  return <AiVoiceContext.Provider value={value}>{children}</AiVoiceContext.Provider>;
}

export function useAiVoice(): AiVoiceContextValue {
  const ctx = useContext(AiVoiceContext);
  if (!ctx) {
    throw new Error('useAiVoice must be used inside AiVoiceProvider');
  }
  return ctx;
}
