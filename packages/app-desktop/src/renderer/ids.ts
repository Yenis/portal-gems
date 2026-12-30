// The ids that transfers, paired connections and polls run under in the
// engine: one count for the whole window, so no two ever share one.

let next = 1;

export const newId = (): number => next++;
