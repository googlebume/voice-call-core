package server_test

import (
	"context"
	"log"
	"net/http"
	"os"
	"time"

	"github.com/googlebume/voice-call-core/server/engine"
	"github.com/googlebume/voice-call-core/server/fault"
	"github.com/googlebume/voice-call-core/server/httpapi"
	"github.com/googlebume/voice-call-core/server/livekit"
	"github.com/googlebume/voice-call-core/server/postgres"
)

// plans is where a host puts its own tariffs and consents.
type plans struct{}

func (plans) Limits(_ context.Context, _, _ string) (engine.Limits, error) {
	minutes, now := 300, time.Now().UTC()
	start := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC)
	return engine.Limits{MaxConcurrent: 5, TenantMinutes: &minutes, PeriodStart: start, PeriodEnd: start.AddDate(0, 1, 0)}, nil
}

func (plans) Authorize(_ context.Context, action engine.Action, who engine.Subject) error {
	if action == engine.ActionDial && who.Metadata["consent"] != "yes" {
		return fault.NewLimit("no_consent", "this person did not agree to calls")
	}
	return nil
}

// The core inside a Go application: its own rules, its own sign-in, events without HTTP.
func Example() {
	config, err := livekit.Load()
	if err != nil {
		log.Fatal(err)
	}
	clients, err := engine.NewLiveKit(config)
	if err != nil {
		log.Fatal(err)
	}
	store, err := postgres.Open(os.Getenv("DATABASE_URL"))
	if err != nil {
		log.Fatal(err)
	}
	ctx := context.Background()
	if err := store.Migrate(ctx); err != nil {
		log.Fatal(err)
	}
	core, err := engine.New(engine.Options{
		Store: store, LiveKit: clients, Policy: plans{},
		Sink: engine.SinkFunc(func(_ context.Context, event engine.Event) error {
			if event.Type == engine.EventSessionEnded {
				log.Printf("%s talked for $%.4f", event.Report.Session.UserID, event.Report.CostUSD)
			}
			return nil
		}),
	})
	if err != nil {
		log.Fatal(err)
	}
	go core.Run(ctx)

	api, err := httpapi.New(httpapi.Options{
		Engine: core, ClientSecret: os.Getenv("VOICE_CORE_CLIENT_SECRET"), InternalToken: os.Getenv("VOICE_CORE_INTERNAL_TOKEN"),
		Auth: httpapi.AuthenticatorFunc(func(r *http.Request) (httpapi.Principal, error) {
			return httpapi.Principal{Name: "my-app", TenantID: "acme"}, nil // check your own session here
		}),
	})
	if err != nil {
		log.Fatal(err)
	}
	log.Fatal(http.ListenAndServe(":8080", api.Handler()))
}
