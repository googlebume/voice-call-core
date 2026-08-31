/**
 * Менеджер зник посеред розмови і повернувся. Жива людина на тому кінці дроту не вдала б, що
 * нічого не сталося: вона перепитала б, зробила зауваження або нагадала, що в неї мало часу.
 *
 * Тут немає готових реплік - і не має бути. Три завчені фрази, які ротуються, розкриваються
 * на другому ж поверненні і читаються як автовідповідач. Замість тексту клієнт отримує рамку
 * поведінки: факт, завдання, градус і заборони, - а слова щоразу добирає сам. Рамок на кожен
 * градус кілька, і вибираються вони випадково: два повернення поспіль з однаковим тоном не
 * мають дати однакову інструкцію.
 */

export type ResumeTone = 'mild' | 'annoyed' | 'pressed'

const ANNOYED_AFTER_SECONDS = 60
const PRESSED_AFTER_SECONDS = 180
/** Нижче цього часу до кінця розмови клієнт прямо каже, що часу майже не лишилось. */
const SHORT_ON_TIME_SECONDS = 120

export interface ResumeInstructionInput {
    tone: ResumeTone
    awaySeconds: number
    resumeCount: number
    previousLines: readonly string[]
    remainingSeconds: number
}

/**
 * Друге і подальші повернення підвищують градус на щабель: двічі по пів хвилини - це вже не
 * «нічого страшного», навіть якщо кожна відлучка окремо коротка.
 */
export function resolveResumeTone(awaySeconds: number, resumeCount: number): ResumeTone {
    const base: ResumeTone =
        awaySeconds > PRESSED_AFTER_SECONDS
            ? 'pressed'
            : awaySeconds >= ANNOYED_AFTER_SECONDS
              ? 'annoyed'
              : 'mild'
    if (resumeCount <= 1) {
        return base
    }
    return escalate(base)
}

function escalate(tone: ResumeTone): ResumeTone {
    if (tone === 'mild') {
        return 'annoyed'
    }
    if (tone === 'annoyed') {
        return 'pressed'
    }
    return 'pressed'
}

const TONE_FRAMES: Record<ResumeTone, readonly string[]> = {
    mild: [
        'Ти легко здивований: співрозмовник пропав і раптом знову на лінії. Переконайся, що він на місці, і поверни розмову туди, де вона обірвалась.',
        'Ти сприймаєш паузу спокійно, але не мовчиш про неї: коротко відзнач, що його не було, і запитай, чи все гаразд.',
        'Ти трохи спантеличений раптовою тишею. Перепитай, чи він тебе чує, і чи є сенс говорити далі.',
    ],
    annoyed: [
        'Ти незадоволений: тебе кинули посеред розмови. Дай це зрозуміти стримано, без грубощів, і запитай, чи він взагалі зацікавлений продовжувати.',
        'Тебе зачепило, що довелося чекати. Скажи про це прямо, одним реченням, і поверни розмову до суті.',
        'Ти сприймаєш це як неповагу до свого часу. Познач це коротко і без образ - і одразу запитай, до чого ви домовляєтесь.',
    ],
    pressed: [
        'Ти на межі того, щоб завершити розмову: тебе змушували чекати, і часу в тебе майже не лишилось. Скажи це прямо і вимагай конкретики зараз.',
        'Терпіння вичерпується. Дай зрозуміти, що це вже не вперше, що твій час обмежений, і що далі говорити варто лише по суті.',
        'Ти роздратований і не приховуєш цього. Постав співрозмовника перед фактом: або зараз конкретна пропозиція, або розмова закінчена.',
    ],
}

const COMMON_RULES = [
    'Заговори першим, одразу, не чекаючи його репліки.',
    'Не вітайся заново - ви вже в розмові.',
    'Не називай цифрами, скільки хвилин чи секунд минуло.',
    'Одна репліка, максимум два речення.',
    'Не пояснюй, звідки ти це знаєш, і не згадуй жодних технічних деталей.',
] as const

export function buildResumeInstruction(
    input: ResumeInstructionInput,
    pick: (bound: number) => number = (bound) => Math.floor(Math.random() * bound),
): string {
    const frames = TONE_FRAMES[input.tone]
    const index = Math.min(Math.max(pick(frames.length), 0), frames.length - 1)

    const lines: string[] = [
        'Співрозмовник щойно повернувся до розмови після того, як зник з неї.',
        input.resumeCount > 1
            ? `Це вже ${input.resumeCount}-те його повернення за цю розмову.`
            : 'Це перше його повернення за цю розмову.',
        frames[index] ?? frames[0] ?? '',
    ]

    if (input.remainingSeconds > 0 && input.remainingSeconds < SHORT_ON_TIME_SECONDS) {
        lines.push('Часу на розмову лишилось зовсім мало - дай це відчути.')
    }

    lines.push(...COMMON_RULES)

    if (input.previousLines.length > 0) {
        lines.push(
            'Це ти вже казав, повертаючись до розмови раніше - скажи інакше, іншими словами:',
            ...input.previousLines.map((line) => `- «${line}»`),
        )
    }

    return lines.join(' ')
}
