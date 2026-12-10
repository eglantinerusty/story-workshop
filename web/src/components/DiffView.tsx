import { diffLines, diffWordsWithSpace } from 'diff';

/** Сравнение двух текстов: удалённое — красным, добавленное — зелёным. Короткие тексты сравниваются по словам. */
export function DiffView({ before, after, beforeLabel, afterLabel }: { before: string; after: string; beforeLabel: string; afterLabel: string }) {
  const byWords = before.length + after.length < 60_000;
  const parts = byWords ? diffWordsWithSpace(before, after) : diffLines(before, after);
  const same = parts.every((p) => !p.added && !p.removed);
  return (
    <div className="diff">
      <div className="diff-legend small">
        <span className="diff-del-sample">− {beforeLabel}</span>
        <span className="diff-add-sample">+ {afterLabel}</span>
      </div>
      {same ? <p className="muted">Тексты совпадают.</p> : (
        <pre className={`diff-body ${byWords ? 'diff-words' : ''}`}>
          {parts.map((p, i) => (
            <span key={i} className={p.added ? 'diff-add' : p.removed ? 'diff-del' : 'diff-same'}>{p.value}</span>
          ))}
        </pre>
      )}
    </div>
  );
}
