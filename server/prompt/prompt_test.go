package prompt

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/googlebume/voice-call-core/server/fault"
)

func TestRender(t *testing.T) {
	template := Template{Text: "Hi {{ NAME }}, {{MOOD|calm}} {{SIZE}}. {not} {{}}", Defaults: map[string]string{"SIZE": "big"}}
	got, err := template.Render(map[string]string{"NAME": "{{MOOD}}"})
	if err != nil || got != "Hi {{MOOD}}, calm big. {not} {{}}" {
		t.Fatalf("%q %v", got, err)
	}
	if _, err := template.Render(nil); !errors.Is(err, fault.ErrValidation) {
		t.Fatalf("a missing variable: %v", err)
	}
}

func TestSources(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "acme"), 0o755); err != nil {
		t.Fatal(err)
	}
	for path, text := range map[string]string{"hello.md": "shared", "acme/hello.md": "own"} {
		if err := os.WriteFile(filepath.Join(dir, path), []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	host := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer secret" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch r.URL.Path {
		case "/p/remote":
			_, _ = w.Write([]byte(`{"text":"from the host for ` + r.URL.Query().Get("tenant_id") + `"}`))
		case "/p/broken":
			w.WriteHeader(http.StatusInternalServerError)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer host.Close()
	chain := Chain{Static{"code": {Text: "in code"}}, Dir(dir), HTTP{BaseURL: host.URL + "/p", Token: "secret"}}
	for _, c := range []struct{ tenant, id, want string }{
		{"acme", "hello", "own"}, {"globex", "hello", "shared"}, {"..", "hello", "shared"}, {"acme", "code", "in code"}, {"acme", "remote", "from the host for acme"},
	} {
		got, err := chain.Load(ctx, c.tenant, c.id)
		if err != nil || got.Text != c.want {
			t.Errorf("%s/%s: %q %v", c.tenant, c.id, got.Text, err)
		}
	}
	for id, want := range map[string]error{"nothing": fault.ErrNotFound, "../acme/hello": fault.ErrNotFound, "broken": fault.ErrUnavailable} {
		if _, err := chain.Load(ctx, "acme", id); !errors.Is(err, want) {
			t.Errorf("%s: %v", id, err)
		}
	}
}
