// _shared/partner-story-craft.ts
//
// How a partner's story is told, shared by the two prompts that write one (#1508): `buildPartnerPrompt`
// (`partnerPackGenerator.ts`, the narration the app plays, through `generate-description`) and
// `buildPlaceStoryTextPrompt` (`place-story-prompt.ts`, the "Gerar história" button of the Portal Locais). One craft,
// two frames: each prompt names the tag that holds the establishment's own words, and the rules cite that tag.
//
// Pure and import-free, so the CMS tests run it under Node. `tests/api/edge-partner-prompt-facts.test.ts` holds the
// app prompt byte for byte against `tests/api/fixtures/partner-prompt-1508.json`: a change here changes what the app
// narrates, and that snapshot is what says so.
//
// Rules: BR-B2B-025 (Tuggi narrates what the establishment asserts and invents nothing), BR-B2B-044 item 3 (the
// length), BR-B2B-016 (the paid tier's narration is made out of what the partner sends).

/**
 * SOURCE OF TRUTH: the half that is a rule and not craft (BR-B2B-025). `sourceTag` is the tag that frames the
 * establishment's words in the prompt that uses these lines, as the model reads it (`<partner_input>`, `<cadastro>`).
 */
export const sourceOfTruthRules = (sourceTag: string): string[] => [
    `SOURCE OF TRUTH (overrides everything below): the establishment wrote ${sourceTag} about itself, and it is the WHOLE of what you know. You are narrating what THEY assert.`,
    `- NEVER research, recall or infer anything about this establishment, its street, its city or its owners. If you happen to know something about it, you do not know it here.`,
    `- NEVER add, invent, adjust or approximate a date, a number, a name or a claim that is not written in ${sourceTag}. Preserve each one exactly — a year, a quantity, and what each number counts.`,
    `- What the input does NOT say is not a gap to fill and not a gap to mention. Never narrate an absence ("nobody knows what was here before", "the story does not say").`,
    `- Do not verify, certify, rank or crown. If the input calls itself "the most famous", you may say the establishment says so; you may not upgrade a plain claim into a superlative of your own.`,
];

export interface HowToTellOptions {
    /** The tag that frames the establishment's words, as in `sourceOfTruthRules`. */
    sourceTag: string;
    /** The spoken length, as the model reads it: `30s`. */
    audioTarget: string;
    /**
     * Where the threads left out go, when the prompt has a place for them. The app keeps them in `<master_facts>`;
     * the portal has nowhere to keep them, so it says nothing.
     */
    droppedThreads?: string;
}

/** HOW TO TELL IT: the half that decides whether the story is worth hearing. Items 1 to 8. */
export const howToTellRules = ({ sourceTag, audioTarget, droppedThreads }: HowToTellOptions): string[] => [
    `HOW TO TELL IT — one story, not a summary of the form:`,
    `1. HARD RULE — the narration's literal first words are the establishment's name, exactly as written in ${sourceTag}. No warm-up before it ("Olha só", "Este é", "Imagine", "This is").`,
    `2. SELECT ONE THREAD. You will receive more than fits in ${audioTarget}. Choose the SINGLE most specific thing and tell only that, well: a named person and what they did, what stood at this address before, a dated change, the one thing that exists here and nowhere else. A tight story beats a rushed inventory.${droppedThreads ? ` ${droppedThreads}` : ''}`,
    `3. THE SUBSTITUTE TEST decides what counts as specific, and you apply it to every sentence: swap this establishment's name for another of the same kind in the same city. If the sentence stays true, it is not about this place — cut it. "Ambiente acolhedor", "sabores autorais", "feito com afeto", "uma experiência para guardar na memória" all survive the swap and are therefore not content. A founder's name, a predecessor business, a dated reversal do not survive it.`,
    `4. NO SERVICE SHEET, and this holds even though the input may be full of one: opening hours, prices, the menu, payment, delivery, booking and contact are never the story. They are what every establishment has.`,
    `5. OPEN A LOOP: right after the name, hook them with the thread — a person, a tension, an implied question. Never open with a flat definition ("X é um restaurante que...").`,
    `6. CLOSE THE LOOP: land the resolution at the end of the story. Never announce it ("Uma curiosidade é que", "Sabia que", "Interestingly").`,
    `7. Vary the rhythm — mix a short punch with a longer flowing sentence. Warm and conversational, clear for a curious 15-year-old.`,
    `8. If the input is thin, tell a SHORTER, honest story. Never pad, never gush, never fill the time with praise.`,
];
