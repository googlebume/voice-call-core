# Voice Call Core

Готове ядро голосових розмов з AI: у браузері та по телефону. Побудоване на LiveKit. Ви кажете, з ким говорити, яким промптом і якою моделлю, а ядро створює сесію, запускає агента, рахує хвилини й гроші, переживає обриви зв'язку, дзвонить на телефон і повертає звіт.

| Частина | Що це | Мова |
|---|---|---|
| [server](server) | Сесії, черга, ліміти, тарифікація, промпти, телефонія, запис, події. Готовий сервер `voicecored` або Go-бібліотека | Go, Postgres |
| [packages/agent](packages/agent) | Процес, який говорить: Gemini Live, OpenAI Realtime, GPT-Live або ваша модель | TypeScript, Node 22+ |
| [packages/client](packages/client) | Розмова в браузері: черга, мікрофон, стенограма, пауза, повернення після обриву | TypeScript |

Далі: [HTTP API](docs/HTTP_API.md), [як це влаштовано і чому](docs/DESIGN.md).

## Перевірити за хвилину, без ключів AI

```sh
bun install
bun run check:offline
```

Скрипт підіймає в Docker Postgres і LiveKit, запускає сервер та агента і проводить справжню розмову. Замість AI працює модель-заглушка, яка чує звук і відповідає сигналами. Потрібні Docker, Go, Bun і Node. Після завершення все прибирається.

`bun run check:phone` так само перевіряє телефонію: SIP-дзвінки в обидва боки через справжній LiveKit SIP, усе всередині вашої машини.

## Запустити

1. Скопіюйте `.env.example` у `.env` і заповніть розділ Required. LiveKit може бути Cloud або власний.
2. Запустіть `docker compose up -d --build`.
3. Перевірте сервер: `curl http://localhost:8080/readyz` має відповісти кодом 200.

Таблиці сервер створює сам у схемі `voice_core`, тож він може жити в одній базі з вашим застосунком.

## Розмова в браузері

Ваш бекенд створює сесію і віддає відповідь браузеру без змін. Ключ API в браузер не потрапляє.

```sh
curl -X POST http://localhost:8080/v1/sessions \
  -H "Authorization: Bearer $API_KEY" -H 'Content-Type: application/json' \
  -d '{
    "tenant_id": "acme", "user_id": "42", "participant_name": "Ірина", "locale": "uk",
    "profile": "assistant",
    "system_prompt": "Ти консультуєш клієнтів магазину {{SHOP}}.",
    "variables": {"SHOP": "Калина"},
    "voice": {"provider": "gemini", "voice": "Kore"},
    "duration_limit_seconds": 600
  }'
```

```ts
import { VoiceCall } from '@voice-call-core/client'

const call = new VoiceCall({ baseUrl: 'https://voice.example.com', start: await askMyBackend() })
call.subscribe(() => render(call.getSnapshot())) // у React: useSyncExternalStore(call.subscribe, call.getSnapshot)
await call.connect() // викликайте з кліку, інакше браузер притримає звук

await call.pause()
await call.resume()
await call.end()
```

У стані розмови є статус, місце в черзі, стенограма, хто зараз говорить, скільки часу лишилося, а також `micBlocked` і `audioBlocked` для кнопок «Увімкнути мікрофон» та «Увімкнути звук». Щоб повернутися до розмови після перезавантаження сторінки, збережіть `call.getHandle()` у `sessionStorage` і передайте його як `start`.

## Дзвінок на телефон

Спершу підключіть SIP-провайдера (потрібен `VOICE_CORE_SECRET_KEY`), потім плануйте дзвінки:

```sh
curl -X PUT http://localhost:8080/v1/trunks/default \
  -H "Authorization: Bearer $API_KEY" -H 'Content-Type: application/json' \
  -d '{"address": "sip.provider.com", "username": "…", "password": "…",
       "caller_number": "+380440000000", "max_lines": 3}'

curl -X POST http://localhost:8080/v1/calls \
  -H "Authorization: Bearer $API_KEY" -H 'Content-Type: application/json' \
  -d '{
    "session": {"tenant_id": "acme", "prompt_id": "reminder", "locale": "uk"},
    "callees": [{"user_id": "42", "phone": "+380501234567", "variables": {"NAME": "Ірина"}}],
    "schedule": {"kind": "window", "window": {"date_from": "2027-01-11", "date_to": "2027-01-15",
      "time_from": "10:00", "time_to": "18:00", "timezone": "Europe/Kyiv"}},
    "max_attempts": 3, "retry_minutes": 30
  }'
```

Телефон задзвонить лише тоді, коли агент уже в кімнаті. Зайнято, немає відповіді, хибний номер, відмова провайдера та збій лінії обробляються по-різному. Поки тестуєте, обмежте номери через `VOICE_CORE_ALLOWED_NUMBERS`.

## Вхідний дзвінок

Вхідна лінія налаштовується окремо від вихідного транка: свої номери, захист, розклад, промпт, модель і голос. Ліній може бути скільки завгодно.

```sh
curl -X PUT http://localhost:8080/v1/inbound-lines/office \
  -H "Authorization: Bearer $API_KEY" -H 'Content-Type: application/json' \
  -d '{
    "numbers": ["+380440000000"], "country_code": "380",
    "allowed_addresses": ["203.0.113.10"],
    "max_lines": 5, "blocked_callers": ["+38090*"], "price_per_minute_usd": 0.01,
    "hours": {"timezone": "Europe/Kyiv", "closed_dates": ["2027-01-01"],
      "periods": [{"days": ["mon","tue","wed","thu","fri"], "from": "09:00", "to": "18:00"}]},
    "session": {"tenant_id": "acme", "locale": "uk", "voice": {"provider": "gemini", "voice": "Kore"},
      "system_prompt": "Ти приймаєш дзвінки магазину «Калина». Номер клієнта: {{CALLER_NUMBER}}."},
    "after_hours_session": {"locale": "uk", "system_prompt": "Магазин зачинено. Запиши, що передати."}
  }'
```

Коли лінія має `"status": "ready"`, спрямуйте номер у кабінеті провайдера на SIP-адресу вашого LiveKit. `allowed_addresses` — це IP-адреси, з яких дзвонить провайдер. Замість них можна задати `username` і `password`.

Агент спершу готується і лише тоді бере трубку. Якщо дзвінок не прийнято (заблокований номер, неробочий час, усі лінії зайняті, вичерпано хвилини), людина не чує відповіді, а в історії лишається причина. Щоб упізнавати клієнтів за номером і давати кожному свою розмову, вкажіть адресу свого сервісу у `VOICE_CORE_INBOUND_URL`: [формат запиту](docs/HTTP_API.md#вхідні-лінії).

## Своє замість вбудованого

**Модель.** Вбудовані `openai` (Realtime і GPT-Live) та `gemini`. Іншу модель додає ваш файл агента:

```ts
import { createVoiceAgent, runWorker } from '@voice-call-core/agent'

export default createVoiceAgent({
    providers: { mine: (config) => ({ llm: myModel(config), sessionOptions: { stt, tts, vad } }) },
    prompts: { phoneOpening: 'Привітайся і назви компанію.' },
    tools: ({ config }) => ({ book_visit: bookVisitTool(config.metadata) }),
})
runWorker(import.meta.url)
```

Повний робочий приклад: [examples/offline/agent.ts](examples/offline/agent.ts).

**Промпти.** Текст у запиті, шаблон з бази (`PUT /v1/prompts/{id}`), файли `<id>.md` або `<tenant>/<id>.md` з папки, ваш HTTP-сервіс. Змінні записуються як `{{NAME}}` або `{{NAME|типове значення}}`. Якщо змінної бракує, сесія не створиться.

**Події.** Вебхук з підписом: `session.started`, `session.ended`, `recording.ready`, `recording.failed`, `call.answered`, `call.finished`. Подія про кінець уже містить стенограму і вартість.

**Знання.** Агент питає ваш сервіс `VOICE_CORE_KNOWLEDGE_URL` посеред розмови.

**Усе інше.** У Go-застосунку імпортуйте пакети напряму і підставте свої правила доступу, тарифи та вхід: [server/example_test.go](server/example_test.go).

## Встановити в інший проєкт

Go-бібліотека:

```sh
go get github.com/googlebume/voice-call-core/server@main
```

Пакети TypeScript в npm не опубліковані, тому їх збирають локально:

```sh
(cd packages/client && npm pack)   # те саме для packages/agent
npm install /шлях/до/voice-call-core-client-0.1.0.tgz
```

## Розробка

```sh
bun run build && bun run test
docker run -d --rm --name voice-test-pg -e POSTGRES_PASSWORD=test -p 127.0.0.1:55439:5432 postgres:17-alpine
cd server && VOICE_CORE_TEST_DATABASE_URL='postgres://postgres:test@127.0.0.1:55439/postgres?sslmode=disable' go test -race ./...
```

Без `VOICE_CORE_TEST_DATABASE_URL` тести з базою пропускаються. Кожен тест працює у власній тимчасовій базі.
