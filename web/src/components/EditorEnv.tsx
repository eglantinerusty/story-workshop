import { createContext, useContext } from 'react';

export type LinkableNote = { id: string; name: string; path: string };

/** Окружение редактора внутри проекта: список записей для ссылок, переход по ссылке, загрузка картинок. */
export type EditorEnv = {
  projectId: string;
  notes: LinkableNote[];
  openNote: (id: string) => void;
  upload: (file: File) => Promise<string>;
  notify: (text: string, kind?: 'info' | 'error') => void;
};

export const EditorEnvCtx = createContext<EditorEnv | null>(null);
export const useEditorEnv = () => useContext(EditorEnvCtx);
