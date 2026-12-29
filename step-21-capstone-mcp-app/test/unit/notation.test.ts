import { describe, expect, it } from "vitest";
import { notation } from "../../widgets/shared/notation";

// _low_ and ^high^, so a line of text can say what the card shows.
const seen = (text: string) => notation(text).map((p) => (p.at === "low" ? `_${p.text}_` : p.at === "high" ? `^${p.text}^` : p.text)).join("");

describe("notation", () => {
  it.each([
    ["k_f[HI]^2", "k_f_[HI]^2^"],
    ["k_f[H2][I2]", "k_f_[H_2_][I_2_]"],
    ["k_f([H2] + [I2])", "k_f_([H_2_] + [I_2_])"],
    ["H2 + I2 ⇌ 2HI", "H_2_ + I_2_ ⇌ 2HI"],
    ["N2+3H2 <=> 2NH3", "N_2_+3H_2_ ⇌ 2NH_3_"],
    ["CH3COOH and C6H12O6 -> CO2", "CH_3_COOH and C_6_H_12_O_6_ → CO_2_"],
    ["Ca(OH)2", "Ca(OH)_2_"],
    ["Cu2+, Na+, OH- and H3O+", "Cu^2+^, Na^+^, OH^−^ and H_3_O^+^"],
    ["NO3-, SO42- and SO4^2-", "NO_3_^−^, SO_4_^2−^ and SO_4_^2−^"],
    ["1 x 10^-7 M", "1 × 10^−7^ M"],
    ["K_{sp} = 10^{-14}", "K_sp_ = 10^−14^"],
    ["$K_c = [\\text{NH}_3]^2$", "K_c_ = [NH_3_]^2^"],
  ])("sets %s", (typed, shown) => expect(seen(typed)).toBe(shown));

  it.each(["H₂O is a liquid.", "Vitamin B12 and vitamin C", "SLO 9.3.5, Topic 9", "A C-H bond in 2 steps", "In 1909, He said No.", "Use 25 cm³ of acid"])("leaves %s alone", (text) => {
    expect(seen(text)).toBe(text);
  });
});
