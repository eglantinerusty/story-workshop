export type User = { id: number; login: string; name: string };

export type Month = { name: string; genitive: string; days: number };
export type Era = { name: string; short?: string; startYear: number };
export type Calendar = {
  months: Month[];
  eras: Era[];
  beforeFirstEra: string;
  templates: { day: string; month: string; year: string };
};

export type Project = { id: string; name: string; calendar: Calendar; createdAt: string };

export type TreeNode = {
  id: string;
  parentId: string | null;
  kind: 'folder' | 'note';
  name: string;
  version: number;
  updatedAt: string;
  updatedBy: number | null;
  status: Status | null;
  variantOf: string | null;
  variantLabel: string | null;
  position: number | null;
};

export type Status = 'draft' | 'wip' | 'canon';
export const STATUS_NAMES: Record<Status, string> = { draft: 'черновик', wip: 'в работе', canon: 'канон' };

export type Variant = { id: string; label: string; isMain: boolean; version: number; updatedAt: string; updatedBy: number | null };

export type CommentAnchor = { exact: string; prefix: string; suffix: string };
export type Comment = {
  id: string;
  targetType: 'note' | 'event';
  targetId: string;
  parentId: string | null;
  anchor: CommentAnchor | null;
  body: string;
  deleted: boolean;
  resolved: boolean;
  resolvedBy: number | null;
  createdAt: string;
  createdBy: number;
  updatedAt: string;
};

export type FieldType = 'text' | 'longtext' | 'number' | 'date' | 'list' | 'link' | 'image' | 'color';
export type Field = { id: string; name: string; type: FieldType; value: any };
export type FieldDef = { id: string; name: string; type: FieldType };
export type Template = { id: string; name: string; fields: FieldDef[]; body: string; updatedAt: string };

export const FIELD_TYPE_NAMES: Record<FieldType, string> = {
  text: 'Строка',
  longtext: 'Текст',
  number: 'Число',
  date: 'Дата мира',
  list: 'Список',
  link: 'Ссылки на записи',
  image: 'Картинки',
  color: 'Палитра',
};

export function emptyValue(type: FieldType): unknown {
  if (type === 'text' || type === 'longtext') return '';
  if (type === 'number' || type === 'date') return null;
  return [];
}

export type NoteState = { body: string; fields: Field[]; tags: string[] };

export type Note = TreeNode & {
  variants: Variant[];
  projectId: string;
  templateId: string | null;
  path: string;
  body: string;
  fields: Field[];
  tags: string[];
  draft: { baseVersion: number; content: string; fields: Field[]; tags: string[]; updatedAt: string } | null;
  presence: string[];
};

export type Snip = { text: string; hit: boolean }[];

export type NoteVersion = { version: number; createdAt: string; userId: number; message: string | null; title: string };

export type TimelineLegendItem = { color: string; label: string };
export type Timeline = { id: string; projectId: string; name: string; position: number | null; view: { origin: number; ppd: number } | null; legend: TimelineLegendItem[]; createdAt: string };
export type Lane = { id: string; name: string; color: string; position: number };
export type TEvent = {
  id: string;
  timelineId: string;
  laneId: string;
  title: string;
  description: string;
  color: string | null;
  start: number;
  duration: number;
  notes: string[];
  version: number;
  updatedAt: string;
  updatedBy: number | null;
};

// ---------- Схемы отношений ----------
/** kind badge — значок: icon — id значка, color — его цвет (может быть пустым) */
export type LegendItem = { color: string; label: string; kind: 'card' | 'edge' | 'badge'; icon?: string };
export type Diagram = { id: string; projectId: string; name: string; position: number | null; legend: LegendItem[]; createdAt: string; updatedAt: string };
export type DCard = {
  id: string; noteId: string | null; label: string; color: string | null; dashed: boolean; color2: string | null; dashed2: boolean; badges: string[]; x: number; y: number; updatedAt: string; updatedBy: number | null;
  /** Для карточки-записи: актуальные данные записи; null — запись удалена */
  note?: { name: string; status: Status | null; image: string | null } | null;
};
export type Arrow = 'none' | 'end' | 'both';
export type DEdge = { id: string; from: string; to: string; label: string; color: string | null; dashed: boolean; arrow: Arrow; bend: number | null; updatedAt: string; updatedBy: number | null };
export type DiagramData = { diagram: Diagram; cards: DCard[]; edges: DEdge[]; links: { from: string; to: string }[] };

// ---------- Пазлы ----------
/** kind: card — цвет события, edge — цвет связи */
export type BoardLegendItem = { color: string; label: string; kind: 'card' | 'edge' };
export type Board = { id: string; projectId: string; name: string; position: number | null; legend: BoardLegendItem[]; createdAt: string; updatedAt: string };
export type BCardEvent = { title: string; start: number; duration: number; timelineId: string; timelineName: string };
export type BCard = {
  id: string; title: string; description: string; color: string | null; x: number; y: number; notes: string[];
  eventId: string | null;
  /** Данные события таймлайна; null — событие удалили с таймлайна */
  event?: BCardEvent | null;
  updatedAt: string; updatedBy: number | null;
};
export type BEdge = { id: string; from: string; to: string; label: string; color: string | null; dashed: boolean; arrow: Arrow; bend: number | null; updatedAt: string; updatedBy: number | null };
export type BoardData = { board: Board; cards: BCard[]; edges: BEdge[] };
export type ProjectEvent = TEvent & { timelineName: string };

// Мост в Electron-обёртку (desktop/src/preload.cjs); в обычном браузере его нет
declare global {
  interface Window {
    storyworkshop?: {
      isDataFolderSet(): Promise<boolean>;
      chooseDataFolder(): Promise<{ ok: boolean }>;
      setTheme(theme: 'light' | 'dark'): void;
    };
  }
}
export type BoardHit = { id: string; title: string; start: number | null; duration: number | null; boardId: string; boardName: string; snippet: Snip };
