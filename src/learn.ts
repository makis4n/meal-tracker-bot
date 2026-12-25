/** The longest a note set with /memory, or added to by the bot, may be. */
export const NOTE_LIMIT = 800;

// A fact is one short sentence; anything longer is not one.
const MAX_FACT_LENGTH = 160;

/**
 * Put a fact on one line, since it is model text that goes into a note and into a message.
 *
 * @param fact The model's `remember`.
 * @returns The fact with every run of whitespace as one space and none at the ends.
 */
export function cleanFact(fact: string): string {
  return fact.replace(/\s+/g, " ").trim();
}

/** The note with the fact added, however long, or null if the fact is not worth adding. */
function joinFact(note: string | null, fact: string): string | null {
  const added = cleanFact(fact);
  if (!added || added.length > MAX_FACT_LENGTH) return null;
  if (!note) return added;
  // Compared sentence by sentence: "Never eats fish." is not already there just because the
  // note says "Never eats fish sauce."
  const same = (text: string) => text.toLowerCase().replace(/[.!?;]+$/, "").trim();
  if (note.split(/(?<=[.!?;])\s+/).some((sentence) => same(sentence) === same(added))) return null;
  return `${note}${/[.!?;]$/.test(note) ? "" : "."} ${added}`;
}

/**
 * Add a lasting fact to a note.
 *
 * @param note The stored note, or null if there is none.
 * @param fact The fact to add.
 * @returns The new note, or null if nothing should be stored: the fact is empty or longer than
 *   160 characters, the note already says it, or the result would be longer than `NOTE_LIMIT`.
 */
export function addFact(note: string | null, fact: string): string | null {
  const joined = joinFact(note, fact);
  return joined !== null && joined.length <= NOTE_LIMIT ? joined : null;
}

/**
 * Tell whether `addFact` rejects a fact only because the note has no room for it.
 *
 * @param note The stored note, or null if there is none.
 * @param fact The fact to add.
 * @returns True if the fact would otherwise have been added.
 */
export function noteIsFull(note: string | null, fact: string): boolean {
  const joined = joinFact(note, fact);
  return joined !== null && joined.length > NOTE_LIMIT;
}
