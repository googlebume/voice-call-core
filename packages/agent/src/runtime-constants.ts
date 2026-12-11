export const PACING_CHECK_INTERVAL_MS = 15_000

// The closing regime is checked far more often than pacing phases: on a two-minute step, a
// fifteen-second delay before the client starts landing the call is an eighth of the exercise.
export const CLOSING_CHECK_INTERVAL_MS = 1_000
export const GEMINI_AUDIO_FORWARD_IDLE_TIMEOUT_MS = 120_000
export const FAREWELL_HANGUP_DELAY_MS = 3_000

// Playout is already awaited by then; this only covers the audio still travelling
// to the browser's jitter buffer.
export const HANGUP_FLUSH_DELAY_MS = 1_200
export const GEMINI_HANGUP_FLUSH_DELAY_MS = 200
export const MANAGER_END_REPLY_TIMEOUT_MS = 9_000

// The model, not a stopwatch, decides when the call actually ends. If it has not called
// end_call by MANAGER_END_REPLY_TIMEOUT_MS - whether it stayed silent or answered without
// finishing the goodbye - it gets one explicit, tool-enabled push to wrap up properly. Only
// if even that produces no end_call within this second window does the app end the call itself.
export const MANAGER_END_NUDGE_FALLBACK_MS = 8_000
export const REALTIME_RECOVERY_CHECK_INTERVAL_MS = 2_000

// How the hangup waits out a client that is still talking, and the cap that keeps a stuck
// "speaking" state from holding the call open.
export const HANGUP_SILENCE_POLL_MS = 400
export const HANGUP_SILENCE_MAX_WAIT_MS = 20_000
export const CLOSING_AFTER_CLIENT_TURN_MS = 700
export const CLOSING_SPEAK_AFTER_SILENCE_MS = 4_000
export const CLOSING_SPOKEN_ONLY_SPEAK_AFTER_SILENCE_MS = 2_500
export const CLOSING_URGENT_SPEAK_AFTER_SILENCE_MS = 1_500
export const FINAL_WRAP_UP_ATTEMPT = 3
export const PROMPTED_SPEECH_TIMEOUT_MS = 20_000
export const SESSION_OPEN_PROBE_EVERY_SECONDS = 5

// A whole call's worth of questions, at a looser bar than full replies: two questions that
// differ only in a word or two are the same question to the manager hearing them.
export const QUESTION_WINDOW_SIZE = 14
export const QUESTION_SIMILARITY = 0.5

// Long enough for a browser to re-join after a hiccup, short enough that a truly absent
// manager does not leave the greeting hanging for the whole session.
export const GREETING_WAIT_TIMEOUT_MS = 15_000

// `waitForParticipant` proves that the browser joined the room, but its audio subscription
// is installed a little later. Starting Gemini's first native-audio reply in that gap makes
// the provider speak into a track the browser has not subscribed to yet.
export const GREETING_MEDIA_SETTLE_MS = 1_250

// Once LocalTrackSubscribed confirms the browser receives the agent audio, the blind settle above
// is not needed; this short margin only lets the browser attach the track before the first word.
export const GREETING_SUBSCRIBED_SETTLE_MS = 300

export const BROWSER_AUDIO_READY_WAIT_MS = 3_000

// LiveKit does not play any agent audio until the browser subscribes to the agent's track, so
// requesting the first line earlier only risks a greeting that is shown but never heard. Past
// this cap the line is requested anyway: LiveKit still delivers it once the subscription lands.
export const AGENT_AUDIO_SUBSCRIBED_WAIT_MS = 8_000

// Gemini publishes its first native-audio track together with the first audio frame. A lone
// "Алло" can finish before the browser has subscribed; a short second sentence keeps that first
// track alive long enough for the greeting to be heard.
export const GEMINI_OPENING_INSTRUCTION =
    'Почни розмову природним привітанням щонайменше з двох коротких речень. Не обмежуйся одним словом «Алло». Одразу після привітання запроси менеджера говорити.'
// A manager call is dialed by the AI client, so the general opening above ("invite the manager to
// speak") makes it act as the one who was called. On the phone the client opens with who it is and
// why it is calling, as the WHO CALLED WHOM block of the prompt says (tz/manager-calls R20 c).
export const PHONE_OPENING_INSTRUCTION =
    "Ти щойно сам зателефонував, і тобі відповіли. Привітайся, назви своє ім'я і одним-двома реченнями " +
    'скажи, чому дзвониш і що тобі потрібно, — за сценарієм дзвінка. Не питай, хто дзвонить чи чого від ' +
    'тебе хочуть, не проси співрозмовника розповідати і не чекай, поки він почне.'
// GPT-Live hears the line itself, while the worker learns the manager spoke only from a transcript
// that lags by a second. The plugin's own ask tells the model not to wait for the caller, which made
// it answer "Алло" over a manager who had already started; this leaves the choice to the model.
export const GPT_LIVE_OPENING_INSTRUCTION =
    'The phone has just been picked up. If the caller has not said anything yet, answer briefly and ' +
    'neutrally, the way your character card says. If the caller has already started speaking, do not ' +
    'greet and do not talk over them: let them finish, then respond to what they actually said.'
export const GEMINI_INTERRUPTED_REPLY_INSTRUCTION =
    'Твоя попередня усна репліка не дійшла до співрозмовника через технічне переривання. Коротко договори або повтори її по суті однією природною фразою. Не згадуй технічну проблему, не називай інструменти й не став нового питання.'

// Realtime providers can stop producing any output - no error event, no closed connection,
// just silence after the manager's turn ended. RealtimeHealth cannot see this: it only reacts
// to errors the SDK actually reports. This nudges the model once, and if that still gets no
// reaction, the call is treated as unrecoverable instead of leaving the caller talking to dead air.
export const SILENT_RESPONSE_NUDGE_INSTRUCTION =
    'Ти довго мовчав після останньої репліки співрозмовника. Відреагуй природно, одним-двома реченнями, по суті того, що щойно сказали. Якщо розмову природно нема куди продовжувати - наприклад, співрозмовник щойно дав зрозуміти, що не зацікавлений, або перейшов у тон, з яким далі говорити нема сенсу, - скажи коротке прощання в ролі й у тому самому ході мовчки заверши дзвінок з результатом «відмова». Не згадуй технічну проблему, не вибачайся за мовчання і не став зайвих запитань.'

export const AUTHORING_SILENT_RESPONSE_NUDGE_INSTRUCTION =
    'You have been silent for a while after the administrator spoke. React naturally in one or two sentences to what they just said and go on with the interview. Do not mention a technical problem, do not apologise for the silence and do not end the call.'

// google.realtime.RealtimeModel's own generateReply() has a fixed 5s wait for a
// "generation_created" event and rejects past it as an unhandled rejection the framework
// swallows silently (voice.AgentSession.generateReply() returns a SpeechHandle synchronously,
// so nothing here ever sees that rejection). A cold Gemini Live connection has been observed
// to take longer than 5s to finish its handshake on the very first call of a session, which
// drops the agent-first greeting on the floor with no error surfaced anywhere. 6s comfortably
// clears that 5s window before we decide the attempt failed and retry.
export const GREETING_RETRY_DELAY_MS = 6_000
export const GREETING_MAX_ATTEMPTS = 2
// GPT-Live usually answers its opening direction within two seconds. A direction cannot be taken
// back, so the second one goes out only after a wider margin and only if no reply audio has arrived
// by then; without it a lost direction (no live session yet, a reconnect) left the client mute.
export const GPT_LIVE_GREETING_RETRY_DELAY_MS = 8_000

// How long the call waits out a manager who left the room. A page reload is back within a couple of
// seconds; this has to cover a slow one and still stay below LIVEKIT_ROOM_DEPARTURE_TIMEOUT, which
// is when LiveKit deletes the room the agent is sitting in and takes the decision away from us.
export const DEFAULT_MANAGER_ABSENCE_GRACE_MS = 25_000
export const MIN_MANAGER_ABSENCE_GRACE_MS = 5_000
export const MAX_MANAGER_ABSENCE_GRACE_MS = 120_000

export const TURN_REPORT_BACKOFF_MS = [500, 1_000, 2_000, 4_000, 8_000] as const
export const TURN_REPORT_FLUSH_TIMEOUT_MS = 10_000
export const MANAGER_LEFT_REPORT_BACKOFF_MS = [500, 1_000, 2_000] as const
export const STARTED_REPORT_BACKOFF_MS = [2_000, 4_000, 8_000, 16_000] as const
