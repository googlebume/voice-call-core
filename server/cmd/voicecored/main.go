// voicecored is the ready-made voice server: the engine, its HTTP API and Postgres, set up from
// the environment. A Go host may import the packages instead and wire them its own way.
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	_ "time/tzdata" // call windows need time zones, and a slim image has none

	"github.com/googlebume/voice-call-core/server/aimodel"
	"github.com/googlebume/voice-call-core/server/engine"
	"github.com/googlebume/voice-call-core/server/httpapi"
	"github.com/googlebume/voice-call-core/server/internal/env"
	"github.com/googlebume/voice-call-core/server/livekit"
	"github.com/googlebume/voice-call-core/server/postgres"
	"github.com/googlebume/voice-call-core/server/prompt"
	"github.com/googlebume/voice-call-core/server/secretbox"
	"github.com/googlebume/voice-call-core/server/session"
)

const (
	startTimeout = time.Minute
	stopTimeout  = 25 * time.Second
)

func main() {
	level := slog.LevelInfo
	if err := level.UnmarshalText([]byte(env.String("LOG_LEVEL", "info"))); err != nil {
		level = slog.LevelInfo
	}
	log := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: level}))
	slog.SetDefault(log)
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, log); err != nil {
		log.Error("voicecored stopped", "error", err)
		os.Exit(1)
	}
}

func run(ctx context.Context, log *slog.Logger) error {
	liveKitConfig, err := livekit.Load()
	if err != nil {
		return err
	}
	clients, err := engine.NewLiveKit(liveKitConfig)
	if err != nil {
		return err
	}
	keys, err := httpapi.ParseAPIKeys(os.Getenv("VOICE_CORE_API_KEYS"))
	if err != nil {
		return fmt.Errorf("VOICE_CORE_API_KEYS: %w", err)
	}
	settings, err := loadSettings(liveKitConfig)
	if err != nil {
		return err
	}
	dsn := os.Getenv("DATABASE_URL")
	if dsn == "" {
		return errors.New("DATABASE_URL is required")
	}
	store, err := postgres.Open(dsn)
	if err != nil {
		return err
	}
	defer store.Close()
	migrateCtx, cancel := context.WithTimeout(ctx, startTimeout)
	err = store.Migrate(migrateCtx)
	cancel()
	if err != nil {
		return err
	}

	options := engine.Options{Store: store, LiveKit: clients, Settings: settings, Prompts: promptSource(store), Logger: log}
	if url := os.Getenv("VOICE_CORE_KNOWLEDGE_URL"); url != "" {
		options.Knowledge = engine.HTTPKnowledge{URL: url, Token: os.Getenv("VOICE_CORE_KNOWLEDGE_TOKEN")}
	}
	if url := os.Getenv("VOICE_CORE_INBOUND_URL"); url != "" {
		options.Inbound = engine.HTTPInbound{URL: url, Token: os.Getenv("VOICE_CORE_INBOUND_TOKEN")}
	}
	var core *engine.Engine
	if url := os.Getenv("VOICE_CORE_WEBHOOK_URL"); url != "" {
		secret := os.Getenv("VOICE_CORE_WEBHOOK_SECRET")
		if len(secret) < 16 {
			return errors.New("VOICE_CORE_WEBHOOK_SECRET must be at least 16 characters")
		}
		encode := httpapi.EventEncoder(func(row *session.Session) engine.Timing { return core.Timing(row) })
		options.Sink = engine.Webhook{URL: url, Secret: secret, Encode: encode}
	}
	if core, err = engine.New(options); err != nil {
		return err
	}

	apiOptions := httpapi.Options{
		Engine: core, Auth: keys, Logger: log,
		ClientSecret: os.Getenv("VOICE_CORE_CLIENT_SECRET"), InternalToken: os.Getenv("VOICE_CORE_INTERNAL_TOKEN"),
		Origins: list("VOICE_CORE_CORS_ORIGINS"),
		Rates: httpapi.Rates{
			API: env.Int("VOICE_CORE_RATE_API", 0), Client: env.Int("VOICE_CORE_RATE_CLIENT", 0),
			SessionsPerUser: env.Int("VOICE_CORE_RATE_SESSIONS_PER_USER", 0),
		},
	}
	if liveKitConfig.WebhookEnabled {
		if apiOptions.Webhooks, err = livekit.NewWebhookVerifier(liveKitConfig); err != nil {
			return err
		}
	}
	api, err := httpapi.New(apiOptions)
	if err != nil {
		return err
	}
	defer api.Close()

	server := &http.Server{
		Addr: env.String("VOICE_CORE_ADDR", ":8080"), Handler: api.Handler(),
		ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 30 * time.Second, WriteTimeout: 60 * time.Second, IdleTimeout: 2 * time.Minute,
	}
	loopCtx, stopLoops := context.WithCancel(ctx)
	defer stopLoops()
	loops := make(chan struct{})
	go func() { defer close(loops); core.Run(loopCtx) }()
	failed := make(chan error, 1)
	go func() { failed <- server.ListenAndServe() }()
	log.Info("voicecored started", "addr", server.Addr, "livekit", liveKitConfig.URL, "agent", liveKitConfig.AgentName, "recording", liveKitConfig.EgressEnabled)

	var cause error
	select {
	case cause = <-failed:
	case <-ctx.Done():
	}
	log.Info("voicecored is stopping")
	stopCtx, cancel := context.WithTimeout(context.Background(), stopTimeout)
	defer cancel()
	stopLoops()
	// The API goes last: a dial in progress waits for the agent's report, and that comes over HTTP.
	<-loops
	waitErr := core.Wait(stopCtx)
	return errors.Join(cause, ignoreDeadline(waitErr), ignoreDeadline(server.Shutdown(stopCtx)))
}

// A dial cut off by the stop is picked up by the sweep of the next process.
func ignoreDeadline(err error) error {
	if errors.Is(err, context.DeadlineExceeded) {
		slog.Warn("stopped before all work was done")
		return nil
	}
	return err
}

func loadSettings(cfg livekit.Config) (engine.Settings, error) {
	settings := engine.Settings{
		AgentName:             cfg.AgentName,
		SessionMax:            env.Duration("VOICE_CORE_SESSION_MAX", 0),
		OrphanTTL:             env.Duration("VOICE_CORE_ORPHAN_TTL", 0),
		MaxResumes:            env.Int("VOICE_CORE_MAX_RESUMES", 0),
		AbsenceGrace:          env.Duration("VOICE_CORE_ABSENCE_GRACE", 0),
		MaxConcurrent:         env.Int("VOICE_CORE_MAX_CONCURRENT", 0),
		MaxWaiting:            env.Int("VOICE_CORE_MAX_WAITING", 0),
		AllowParallelSessions: env.Bool("VOICE_CORE_ALLOW_PARALLEL_SESSIONS", false),
		KnowledgeMaxCalls:     env.Int("VOICE_CORE_KNOWLEDGE_MAX_CALLS", 0),
		AgentWait:             env.Duration("VOICE_CORE_AGENT_WAIT", 0),
		AllowedNumbers:        list("VOICE_CORE_ALLOWED_NUMBERS"),
		RecordByDefault:       env.Bool("VOICE_CORE_RECORD_BY_DEFAULT", false),
		RecordingPrefix:       os.Getenv("VOICE_CORE_RECORDING_PREFIX"),
		Recording: livekit.S3Target{
			AccessKey: os.Getenv("VOICE_CORE_S3_ACCESS_KEY"), Secret: os.Getenv("VOICE_CORE_S3_SECRET_KEY"),
			Region: os.Getenv("VOICE_CORE_S3_REGION"), Bucket: os.Getenv("VOICE_CORE_S3_BUCKET"),
			Endpoint: os.Getenv("VOICE_CORE_S3_ENDPOINT"), ForcePathStyle: env.Bool("VOICE_CORE_S3_FORCE_PATH_STYLE", false),
		},
		Voice: session.VoiceDefaults{
			Provider: aimodel.Provider(os.Getenv("VOICE_CORE_PROVIDER")),
			Models: map[aimodel.Provider]string{
				aimodel.ProviderOpenAI: os.Getenv("OPENAI_REALTIME_MODEL"), aimodel.ProviderGemini: os.Getenv("GEMINI_LIVE_MODEL"),
			},
			TranscribeModels: map[aimodel.Provider]string{aimodel.ProviderOpenAI: os.Getenv("OPENAI_TRANSCRIBE_MODEL")},
			Voices: map[aimodel.Provider]string{
				aimodel.ProviderOpenAI: os.Getenv("OPENAI_REALTIME_VOICE"), aimodel.ProviderGemini: os.Getenv("GEMINI_LIVE_VOICE"),
			},
			BackendModel: os.Getenv("OPENAI_LIVE_BACKEND_MODEL"), BackendEffort: os.Getenv("OPENAI_LIVE_BACKEND_EFFORT"),
		},
	}
	if cfg.EgressEnabled && settings.Recording.Bucket == "" {
		return engine.Settings{}, errors.New("VOICE_CORE_S3_BUCKET is required when LIVEKIT_EGRESS_ENABLED is on")
	}
	if raw := os.Getenv("VOICE_CORE_SECRET_KEY"); raw != "" {
		key, err := secretbox.ParseKey(raw)
		if err != nil {
			return engine.Settings{}, fmt.Errorf("VOICE_CORE_SECRET_KEY: %w", err)
		}
		settings.SecretKey = &key
	}
	return settings, nil
}

// promptSource looks in the database first, then in the folder, then asks the host's service.
func promptSource(store *postgres.Store) prompt.Source {
	sources := prompt.Chain{store}
	if dir := os.Getenv("VOICE_CORE_PROMPTS_DIR"); dir != "" {
		sources = append(sources, prompt.Dir(dir))
	}
	if url := os.Getenv("VOICE_CORE_PROMPTS_URL"); url != "" {
		sources = append(sources, prompt.HTTP{BaseURL: url, Token: os.Getenv("VOICE_CORE_PROMPTS_TOKEN")})
	}
	return sources
}

func list(key string) []string {
	var items []string
	for _, item := range strings.Split(os.Getenv(key), ",") {
		if item = strings.TrimSpace(item); item != "" {
			items = append(items, item)
		}
	}
	return items
}
