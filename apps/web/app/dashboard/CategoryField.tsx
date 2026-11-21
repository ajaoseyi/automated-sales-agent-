"use client";
import { useState } from "react";

const PRESETS = ["Fashion & accessories", "Beauty", "Food & drinks", "Electronics", "Home"];

/** Category text field with one-tap presets. */
export function CategoryField() {
  const [value, setValue] = useState("");
  return (
    <div className="field">
      <label htmlFor="category">Category</label>
      <input id="category" name="category" maxLength={80} placeholder="e.g. Fashion & accessories" value={value} onChange={(e) => setValue(e.target.value)} />
      <div className="cat-chips" role="group" aria-label="Common categories">
        {PRESETS.map((p) => (
          <button key={p} type="button" className="quiet" aria-pressed={value === p} onClick={() => setValue(p)}>{p}</button>
        ))}
      </div>
    </div>
  );
}
