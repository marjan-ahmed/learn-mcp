import type { ReactNode } from "react";

// The pieces of a form, so every form in every widget labels, explains and
// reports problems the same way. The order form uses them; a future form
// (settings, an import) should too.

// A labelled control with optional help under it. `htmlFor` must match the
// control's id, so clicking the label focuses the control.
export function Field({ label, htmlFor, help, children }: { label: string; htmlFor: string; help?: string; children: ReactNode }) {
  return (
    <div className="sr-field">
      <label htmlFor={htmlFor}>{label}</label>
      {children}
      {help && <p className="sr-help">{help}</p>}
    </div>
  );
}

// A group of controls under one heading (the lines of an order).
export function FieldGroup({ legend, disabled, children }: { legend: string; disabled?: boolean; children: ReactNode }) {
  return (
    <fieldset className="sr-fieldgroup" disabled={disabled}>
      <legend>{legend}</legend>
      {children}
    </fieldset>
  );
}

export function Help({ children }: { children: ReactNode }) {
  return <p className="sr-help">{children}</p>;
}

// A problem the user must fix, or the server's reason for refusing. Announced
// at once (role="alert").
export function FormAlert({ children }: { children: ReactNode }) {
  return (
    <div className="sr-alert" role="alert">
      {children}
    </div>
  );
}

// The buttons at the end of a form; the first is the main action.
export function FormActions({ children }: { children: ReactNode }) {
  return <div className="sr-actions">{children}</div>;
}
