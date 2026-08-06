export interface RepetitionVerdict {
    repeated: boolean
    similarity: number
}

function normalize(text: string): string {
    return text
        .toLowerCase()
        .replace(/[^\p{L}\s]/gu, ' ')
        .replace(/\d+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
}

function trigrams(text: string): Set<string> {
    const result = new Set<string>()
    if (text.length < 3) {
        return result
    }
    for (let index = 0; index <= text.length - 3; index += 1) {
        result.add(text.slice(index, index + 3))
    }
    return result
}

function jaccardSimilarity(left: string, right: string): number {
    const leftTrigrams = trigrams(normalize(left))
    const rightTrigrams = trigrams(normalize(right))
    if (leftTrigrams.size === 0 && rightTrigrams.size === 0) {
        return 1
    }
    if (leftTrigrams.size === 0 || rightTrigrams.size === 0) {
        return 0
    }
    let intersection = 0
    for (const value of leftTrigrams) {
        if (rightTrigrams.has(value)) {
            intersection += 1
        }
    }
    const union = leftTrigrams.size + rightTrigrams.size - intersection
    return union === 0 ? 0 : intersection / union
}

export class RepetitionGuard {
    private readonly window: string[] = []
    private readonly windowSize: number
    private readonly threshold: number

    constructor(windowSize = 6, threshold = 0.62) {
        this.windowSize = windowSize
        this.threshold = threshold
    }

    check(text: string): RepetitionVerdict {
        const normalized = normalize(text)
        if (normalized.length < 12) {
            return { repeated: false, similarity: 0 }
        }

        let maxSimilarity = 0
        for (const previous of this.window) {
            const similarity = jaccardSimilarity(normalized, previous)
            if (similarity > maxSimilarity) {
                maxSimilarity = similarity
            }
        }

        this.window.push(normalized)
        if (this.window.length > this.windowSize) {
            this.window.shift()
        }

        return {
            repeated: maxSimilarity >= this.threshold,
            similarity: maxSimilarity,
        }
    }
}
