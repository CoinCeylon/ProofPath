import { createContext, useContext } from 'react';

export type AppMode = 'user' | 'dev';

export interface AppModeValue {
  mode: AppMode | null;
  isDev: boolean;
}

const ModeContext = createContext<AppModeValue>({ mode: null, isDev: false });

export const ModeProvider = ModeContext.Provider;

export function useAppMode(): AppModeValue {
  return useContext(ModeContext);
}
