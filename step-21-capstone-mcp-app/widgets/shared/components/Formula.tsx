import { Fragment } from "react";
import { notation } from "../notation";
import { plain } from "../untrusted";

// Text that may hold formulae, with their small numbers set low or high.
export function Formula({ text, max }: { text: unknown; max: number }) {
  return (
    <>
      {notation(plain(text, max)).map((p, i) => (p.at === "low" ? <sub key={i}>{p.text}</sub> : p.at === "high" ? <sup key={i}>{p.text}</sup> : <Fragment key={i}>{p.text}</Fragment>))}
    </>
  );
}
