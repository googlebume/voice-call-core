/**
 * The realtime model happily asks the same question, in the same words, call after call - the
 * prompt alone does not stop it. Extracting the questions the client actually asked lets the
 * worker notice a near-repeat mid-call and nudge for a different one, which is the only signal
 * that reaches the model once the session is already running.
 */

/** Sentence-ish split: question marks end a question, other terminators just cut the chunk. */
export function extractQuestions(text: string): string[] {
    const questions: string[] = []
    let current = ''

    for (const char of text) {
        if (char === '?') {
            const question = current.trim()
            if (question !== '') {
                questions.push(question)
            }
            current = ''
            continue
        }
        if (char === '.' || char === '!' || char === '\n') {
            current = ''
            continue
        }
        current += char
    }

    return questions
}
