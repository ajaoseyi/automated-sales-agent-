"use client";
import { Close } from "./icons";

export interface Column<R> {
  key: keyof R & string;
  label: string;
  type?: "text" | "money" | "checkbox" | "textarea";
  placeholder?: string;
  width?: string;
  required?: boolean;
  /** Bold input text (the row's main name). */
  strong?: boolean;
}

/**
 * Controlled table editor. The parent owns `rows`; the whole list is posted as
 * JSON in a hidden "rows" field and the server action diffs/replaces it.
 * On narrow screens each row becomes a stacked card (see .table-edit CSS).
 */
export function EditableTable<R extends Record<string, unknown>>(props: {
  columns: Column<R>[];
  rows: R[];
  onChange: (rows: R[]) => void;
  newRow: () => R;
  addLabel: string;
  emptyText: string;
  readOnly?: boolean;
  /** Non-editable column rendered after the inputs (e.g. inline photo uploads). Not posted with `rows`. */
  extra?: { label: string; width?: string; render: (row: R, index: number) => React.ReactNode };
}) {
  const { columns, rows, onChange, readOnly, extra } = props;
  const set = (i: number, key: keyof R, value: unknown) => onChange(rows.map((r, j) => (j === i ? { ...r, [key]: value } : r)));
  const remove = (i: number) => onChange(rows.filter((_, j) => j !== i));

  return (
    <>
      <input type="hidden" name="rows" value={JSON.stringify(rows)} />
      {rows.length === 0 ? (
        <p className="empty">{props.emptyText}</p>
      ) : (
        <div className="table-scroll">
          <table className="table-edit">
            <thead>
              <tr>
                {columns.map((c) => <th key={c.key} style={{ width: c.width }} className={c.type === "checkbox" ? "center" : undefined}>{c.label}</th>)}
                {extra && <th style={{ width: extra.width }}>{extra.label}</th>}
                {!readOnly && <th style={{ width: 48 }}><span className="sr-only">Remove</span></th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>
                  {columns.map((c) => {
                    const id = `r${i}-${c.key}`;
                    const v = r[c.key];
                    return (
                      <td key={c.key} data-label={c.label} className={c.type === "checkbox" ? "cell-check" : undefined}>
                        <label htmlFor={id} className="sr-only">{c.label}, row {i + 1}</label>
                        {c.type === "checkbox" ? (
                          <input id={id} type="checkbox" className="toggle" checked={!!v} onChange={(e) => set(i, c.key, e.target.checked)} />
                        ) : c.type === "textarea" ? (
                          <textarea id={id} rows={1} value={String(v ?? "")} placeholder={c.placeholder} onChange={(e) => set(i, c.key, e.target.value)} />
                        ) : c.type === "money" ? (
                          <div className="money"><span aria-hidden>₦</span><input id={id} inputMode="decimal" value={String(v ?? "")} placeholder={c.placeholder} required={c.required} onChange={(e) => set(i, c.key, e.target.value)} /></div>
                        ) : (
                          <input id={id} className={c.strong ? "strong" : undefined} value={String(v ?? "")} placeholder={c.placeholder} required={c.required} onChange={(e) => set(i, c.key, e.target.value)} />
                        )}
                      </td>
                    );
                  })}
                  {extra && <td data-label={extra.label} className="cell-extra">{extra.render(r, i)}</td>}
                  {!readOnly && (
                    <td className="cell-remove">
                      <button type="button" className="icon-button" aria-label={`Remove row ${i + 1}`} onClick={() => remove(i)}><Close /></button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!readOnly && (
        <button type="button" className="add-row" onClick={() => onChange([...rows, props.newRow()])}>+ {props.addLabel}</button>
      )}
    </>
  );
}
