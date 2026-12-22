// Package prompt loads system prompts and fills in their variables. A prompt may come from code,
// files, a database or the host's own service; the engine only sees a Source.
package prompt

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/googlebume/voice-call-core/server/fault"
)

const maxTemplateBytes = 200_000

var (
	idPattern   = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)
	placeholder = regexp.MustCompile(`\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?:\|([^{}]*))?\}\}`)
)

// Template is a prompt with {{NAME}} or {{NAME|default}} placeholders.
type Template struct {
	Text     string            `json:"text"`
	Defaults map[string]string `json:"defaults,omitempty"`
}

// Source finds a template; a missing one is fault.ErrNotFound. Tenants may have different texts
// under the same id.
type Source interface {
	Load(ctx context.Context, tenantID, id string) (Template, error)
}

func ValidID(id string) bool { return idPattern.MatchString(id) }

// Render fills the placeholders in one pass, so a value that itself holds {{...}} is left as text.
// It fails when a variable without a default is missing: a prompt with a hole must not reach a call.
func (t Template) Render(variables map[string]string) (string, error) {
	var missing []string
	text := placeholder.ReplaceAllStringFunc(t.Text, func(match string) string {
		parts := placeholder.FindStringSubmatch(match)
		if value, ok := variables[parts[1]]; ok {
			return value
		}
		if value, ok := t.Defaults[parts[1]]; ok {
			return value
		}
		if strings.Contains(match, "|") {
			return strings.TrimSpace(parts[2])
		}
		if !slices.Contains(missing, parts[1]) {
			missing = append(missing, parts[1])
		}
		return ""
	})
	if len(missing) > 0 {
		return "", fmt.Errorf("%w: the prompt needs variables: %s", fault.ErrValidation, strings.Join(missing, ", "))
	}
	return strings.TrimSpace(text), nil
}

// Section is a titled part of a prompt built in code.
type Section struct{ Title, Body string }

// Assemble joins the sections that have a body, each under its own heading.
func Assemble(sections ...Section) string {
	parts := make([]string, 0, len(sections))
	for _, section := range sections {
		body := strings.TrimSpace(section.Body)
		if body == "" {
			continue
		}
		if title := strings.TrimSpace(section.Title); title != "" {
			body = "# " + title + "\n" + body
		}
		parts = append(parts, body)
	}
	return strings.Join(parts, "\n\n")
}

// Static keeps templates in code.
type Static map[string]Template

func (s Static) Load(_ context.Context, _, id string) (Template, error) {
	if template, ok := s[id]; ok {
		return template, nil
	}
	return Template{}, notFound(id)
}

// Dir reads <dir>/<tenant>/<id>.md, then <dir>/<id>.md, on every call, so edits apply at once.
type Dir string

func (d Dir) Load(_ context.Context, tenantID, id string) (Template, error) {
	if !ValidID(id) {
		return Template{}, notFound(id)
	}
	paths := []string{filepath.Join(string(d), id+".md")}
	if ValidID(tenantID) {
		paths = slices.Insert(paths, 0, filepath.Join(string(d), tenantID, id+".md"))
	}
	for _, path := range paths {
		raw, err := os.ReadFile(path)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return Template{}, fmt.Errorf("%w: read prompt %q: %v", fault.ErrUnavailable, id, err)
		}
		return Template{Text: string(raw)}, nil
	}
	return Template{}, notFound(id)
}

// HTTP asks the host's service: GET <BaseURL>/<id>?tenant_id=... must answer a Template as JSON.
type HTTP struct {
	BaseURL string
	Token   string // sent as a bearer token when set
	Client  *http.Client
}

func (h HTTP) Load(ctx context.Context, tenantID, id string) (Template, error) {
	if !ValidID(id) {
		return Template{}, notFound(id)
	}
	address := strings.TrimSuffix(h.BaseURL, "/") + "/" + url.PathEscape(id) + "?tenant_id=" + url.QueryEscape(tenantID)
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return Template{}, fmt.Errorf("prompt request: %w", err)
	}
	request.Header.Set("Accept", "application/json")
	if h.Token != "" {
		request.Header.Set("Authorization", "Bearer "+h.Token)
	}
	client := h.Client
	if client == nil {
		client = &http.Client{Timeout: 5 * time.Second}
	}
	response, err := client.Do(request)
	if err != nil {
		return Template{}, fmt.Errorf("%w: load prompt %q: %v", fault.ErrUnavailable, id, err)
	}
	defer response.Body.Close()
	switch {
	case response.StatusCode == http.StatusNotFound:
		return Template{}, notFound(id)
	case response.StatusCode != http.StatusOK:
		return Template{}, fmt.Errorf("%w: load prompt %q: HTTP %d", fault.ErrUnavailable, id, response.StatusCode)
	}
	var template Template
	if err := json.NewDecoder(io.LimitReader(response.Body, 2*maxTemplateBytes)).Decode(&template); err != nil {
		return Template{}, fmt.Errorf("%w: load prompt %q: %v", fault.ErrUnavailable, id, err)
	}
	return template, nil
}

// Chain asks each source in turn until one has the prompt. Any other error stops it: falling
// through on an outage would silently change what the agent says.
type Chain []Source

func (c Chain) Load(ctx context.Context, tenantID, id string) (Template, error) {
	for _, source := range c {
		template, err := source.Load(ctx, tenantID, id)
		if !errors.Is(err, fault.ErrNotFound) {
			return template, err
		}
	}
	return Template{}, notFound(id)
}

func notFound(id string) error { return fmt.Errorf("%w: prompt %q", fault.ErrNotFound, id) }
