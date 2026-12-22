# HTTP API

Тіла запитів і відповідей у JSON, час у RFC 3339. Невідоме поле в запиті є помилкою.

## Хто як входить

| Шлях | Хто | Заголовок |
|---|---|---|
| `/v1/…` | Ваш бекенд | `Authorization: Bearer <ключ API>` |
| `/v1/client/…` | Браузер | `Authorization: Bearer <client_token>` |
| `/internal/v1/…` | Агент | `X-Internal-Token` |
| `/webhooks/livekit` | LiveKit | підпис LiveKit |

Ключ із `VOICE_CORE_API_KEYS` прив'язаний до одного tenant або діє для всіх (`*`). Ключ для всіх завжди вказує `tenant_id`. `client_token` відкриває рівно одну сесію або одне місце в черзі й діє 6 годин.

## Помилки

```json
{"error": {"code": "validation_failed", "message": "some fields are wrong", "fields": {"address": "required"}}}
```

| Статус | `code` |
|---|---|
| 401, 403, 404 | `unauthorized`, `forbidden`, `not_found` |
| 402 | `tenant_minutes_exhausted`, `user_minutes_exhausted` |
| 409 | `active_session_exists` (є `session_id`), `resume_limit`, `trunk_not_configured`, `trunk_not_ready`, `conflict` |
| 410 | `session_ended` |
| 422 | `validation_failed` |
| 429 | `rate_limited` (є `Retry-After`), `queue_full` |
| 503 | `unavailable` |

## Сесії

| Запит | Дія |
|---|---|
| `POST /v1/sessions` | Створити. 201 — можна заходити, 202 — черга |
| `GET /v1/sessions?user_id&status&limit&after` | Список, нові спершу. Наступна сторінка: `after` = `next` |
| `GET /v1/sessions/{id}` | Звіт: стан, стенограма, токени, вартість |
| `POST /v1/sessions/{id}/end` | Завершити |

Поля створення. Обов'язкові `user_id` та одне з `system_prompt` і `prompt_id`:

| Поле | Значення |
|---|---|
| `tenant_id`, `user_id` | Ваші ідентифікатори, до 128 символів без пробілів |
| `participant_name` | Ім'я людини в кімнаті |
| `system_prompt` або `prompt_id`, `variables` | Текст чи шаблон, і значення для `{{NAME}}` |
| `profile` | `assistant`, `counterpart`, `interview` |
| `voice` | `provider`, `model`, `voice`, `speed`, `temperature`, `transcribe_model`, `vad_silence_ms`, `vad_prefix_padding_ms`, для GPT-Live також `backend_model` і `backend_reasoning_effort` |
| `locale`, `follow_spoken_language` | Мова розмови; чи переходити на мову людини |
| `greeting` | `agent_first` або `user_first` |
| `duration_limit_seconds`, `closing` | Від 30 до 14400; `ceiling`, `planned`, `exact` |
| `soft_min_seconds`, `soft_max_seconds` | До першого агент не згортає розмову, після другого починає закруглюватися |
| `outcomes` | Можливі результати: `[{"id": "booked", "description": "візит записано"}]` |
| `knowledge_ids` | Де шукати відповіді |
| `metadata` | До 50 рядків; доходять до агента й у події |
| `recording` | Чи записувати |

Відповідь 201:

```json
{
  "status": "ready",
  "session": {"id": "…", "status": "pending", "timing": {"remaining_seconds": 600, "paused": false}},
  "connection": {"url": "wss://…", "token": "…", "room": "…", "identity": "…", "expires_at": "…"},
  "client_token": "…"
}
```

Відповідь 202: `{"status": "queued", "queue": {"id", "position", "poll_after_seconds"}, "client_token"}`.

## Для браузера

Ці запити робить пакет `@voice-call-core/client`.

| Запит | Дія |
|---|---|
| `GET /v1/client/sessions/{id}` | Стан і годинник |
| `POST /v1/client/sessions/{id}/token` | Зайти знову; якщо агент уже пішов, викликає нового |
| `POST /v1/client/sessions/{id}/pause` | `{"paused": true}` |
| `POST /v1/client/sessions/{id}/end` | Завершити |
| `GET`, `DELETE /v1/client/queue/{id}` | Чекати далі, вийти з черги |

## Дзвінки

| Запит | Дія |
|---|---|
| `POST /v1/calls` | Запланувати до 200 дзвінків: усі або жодного |
| `GET /v1/calls`, `GET /v1/calls/{id}` | Список; один дзвінок з усіма спробами. Фільтр `direction`: `inbound` або `outbound` |
| `POST /v1/calls/{id}/cancel` | Скасувати, поки телефон не дзвонить. Живу розмову завершує `/v1/sessions/{id}/end` |
| `POST /v1/calls/{id}/reschedule` | Нове значення `schedule` |

`session` має ті самі поля, що й створення сесії, крім `user_id`. Він, телефон, ім'я, `variables` та `metadata` вказуються для кожного в `callees`. Також є `trunk_id` (`default`), `max_attempts` (2, до 10) і `retry_minutes` (15, до 1440).

`schedule.kind`: `now`; `exact` зі `scheduled_at`; `window` з `date_from`, `date_to`, `time_from`, `time_to`, `timezone` — випадкова мить у ці години.

## Транки

Лише ключ для всіх tenant.

| Запит | Дія |
|---|---|
| `GET /v1/trunks`, `GET`, `PUT`, `DELETE /v1/trunks/{id}` | Налаштування SIP. Пароль назад не віддається; порожній пароль лишає збережений |
| `POST /v1/trunks/{id}/check` | Перевірити лінію: `{"phone": "+380…"}` |

Поля: `address`, `port` (5060), `transport` (`udp`, `tcp`, `tls`), `username`, `password`, `caller_number`, `from_user`, `number_format` (`e164` або `national`, тобто без плюса), `max_lines` (1), `ringing_seconds` (30), `price_per_minute_usd`, `paused`, `provider`.

## Вхідні лінії

Лише ключ для всіх tenant.

| Запит | Дія |
|---|---|
| `GET /v1/inbound-lines` | Усі лінії |
| `GET`, `PUT`, `DELETE /v1/inbound-lines/{id}` | Одна лінія. Поки на ній говорять, видалення повертає 409 |

| Поле | Значення |
|---|---|
| `session` | Розмова: ті самі поля, що й створення сесії. `user_id` необов'язковий, типово `phone:<номер>` |
| `after_hours_session` | Розмова поза `hours`. Без неї такі дзвінки не приймаються |
| `numbers` | Ваші номери. Один номер належить одній лінії |
| `allowed_addresses` | IP-адреси або підмережі провайдера |
| `username`, `password` | Вхід за паролем. Пароль назад не віддається; порожній лишає збережений |
| `allow_any_address` | `true`, якщо немає ні адрес, ні пароля. Тоді подзвонити може будь-хто в інтернеті; потрібні `numbers` |
| `encryption` | Шифрування звуку: `disable`, `allow`, `require` |
| `country_code` | Напр. `380`: перетворює `0501234567` на `+380501234567` |
| `max_lines` | Одночасних дзвінків: 10, до 1000 |
| `ringing_seconds` | Скільки чекати на агента: 30, від 10 до 120 |
| `allowed_callers`, `blocked_callers` | Номери або початки номерів: `+38067*` |
| `reject_anonymous` | Не приймати приховані номери |
| `hours` | `timezone`, `periods` (`days` від `mon` до `sun`, `from`, `to`, до `24:00`), `closed_dates` |
| `price_per_minute_usd`, `paused`, `provider` | Тариф, пауза, назва провайдера |

У промпті доступні `{{CALLER_NUMBER}}` і `{{CALLED_NUMBER}}`. Прихований номер дає `unknown`.

Причини відмови у `failure_reason`: `line_paused`, `lines_busy`, `outside_hours`, `caller_blocked`, `not_allowed`, `minutes_exhausted`, `request_invalid`, `internal_error`.

**Свій вибір розмови.** Якщо задано `VOICE_CORE_INBOUND_URL`, ядро перед кожною відповіддю надсилає туди `POST` з ключем `Authorization: Bearer <VOICE_CORE_INBOUND_TOKEN>`:

```json
{"line_id": "office", "from": "+380501234567", "to": "+380440000000", "sip_call_id": "SCL_…", "after_hours": false, "session": {…}}
```

Відповідь до 4 секунд: `{"session": {"user_id": "42", "variables": {"NAME": "Ірина"}}}` лише з тим, що треба змінити, або `{"reject": true}`.

## Ліміти, витрати, промпти, голоси

| Запит | Дія |
|---|---|
| `GET`, `PUT /v1/tenants/{id}/limits` | `max_concurrent`, `tenant_minutes`, `user_minutes`, `period_start`, `period_end`. `null` — без ліміту; без періоду — календарний місяць UTC. Змінює лише ключ для всіх |
| `GET /v1/usage?from&to&user_id` | Секунди розмов і вартість за моделями |
| `GET`, `PUT`, `DELETE /v1/prompts/{id}` | `{"text", "defaults"}`. Шаблон tenant важливіший за спільний |
| `GET /v1/voices?provider&model` | Голоси, якими вміє говорити модель |

## Події

Ядро надсилає `POST` на `VOICE_CORE_WEBHOOK_URL`:

```
X-Voice-Event: session.ended
X-Voice-Event-Id: …
X-Voice-Signature: t=1798000000,v1=<hex HMAC-SHA256(secret, "<t>.<тіло>")>
```

Тіло: `id`, `type`, `tenant_id`, `occurred_at`, а також `session` (той самий звіт, що й `GET /v1/sessions/{id}`) і/або `call`. Відповідайте кодом 2xx до 10 секунд. Інакше подія повторюється дедалі рідше протягом двох діб. Повтори можливі, порядок не гарантований.

## Знання і промпти з вашого сервісу

- `VOICE_CORE_KNOWLEDGE_URL` отримує `POST {"tenant_id", "session_id", "knowledge_ids", "query", "top_k"}` і відповідає `{"fragments": ["…"]}`. Відповідь потрібна якнайшвидше: агент чекає близько секунди.
- `VOICE_CORE_PROMPTS_URL` отримує `GET <адреса>/<id>?tenant_id=…` і відповідає `{"text", "defaults"}` або 404.
