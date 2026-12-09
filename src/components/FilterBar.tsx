// Plain GET form so filters live in the URL (shareable, back-button friendly).
export default function FilterBar({ fields, values }: { fields: { name: string; label: string; options?: [string, string][]; placeholder?: string }[]; values: Record<string, string | undefined> }) {
  return (
    <form className="mb-3 flex flex-wrap items-end gap-2">
      {fields.map((f) => (
        <label key={f.name} className="text-xs text-slate-500">{f.label}
          {f.options ? (
            <select name={f.name} defaultValue={values[f.name] ?? ""} className="field mt-0.5 w-40 py-1">{f.options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          ) : <input name={f.name} defaultValue={values[f.name] ?? ""} placeholder={f.placeholder} className="field mt-0.5 w-52 py-1" />}
        </label>
      ))}
      <button className="btn-ghost py-1">Apply</button>
    </form>
  );
}
