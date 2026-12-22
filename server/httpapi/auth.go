package httpapi

import (
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
)

const minSecret = 32

var errUnauthorized = errors.New("unauthorized")

// Principal is who calls the API. An empty TenantID may work with every tenant and with what
// belongs to none: trunks, limits, shared prompts.
type Principal struct {
	Name     string // for rate limits
	TenantID string
}

// Authenticator lets a host plug in its own sign-in. Any error means 401.
type Authenticator interface {
	Authenticate(r *http.Request) (Principal, error)
}

type AuthenticatorFunc func(r *http.Request) (Principal, error)

func (f AuthenticatorFunc) Authenticate(r *http.Request) (Principal, error) { return f(r) }

// APIKeys accepts "Authorization: Bearer <key>". Only hashes stay in memory.
type APIKeys []apiKey

type apiKey struct {
	hash   [sha256.Size]byte
	tenant string
}

// ParseAPIKeys reads "key=tenant,key=*"; "*" is a key for every tenant.
func ParseAPIKeys(raw string) (APIKeys, error) {
	var keys APIKeys
	for i, part := range strings.Split(raw, ",") {
		if part = strings.TrimSpace(part); part == "" {
			continue
		}
		at := strings.LastIndex(part, "=")
		if at < minSecret || at == len(part)-1 {
			return nil, fmt.Errorf("API key %d: want <key of at least %d characters>=<tenant or *>", i+1, minSecret)
		}
		tenant := part[at+1:]
		if tenant == "*" {
			tenant = ""
		}
		keys = append(keys, apiKey{hash: sha256.Sum256([]byte(part[:at])), tenant: tenant})
	}
	if len(keys) == 0 {
		return nil, errors.New("at least one API key is required")
	}
	return keys, nil
}

func (k APIKeys) Authenticate(r *http.Request) (Principal, error) {
	hash := sha256.Sum256([]byte(bearer(r)))
	found := Principal{}
	for _, key := range k {
		if subtle.ConstantTimeCompare(hash[:], key.hash[:]) == 1 {
			found = Principal{Name: "key:" + base64.RawURLEncoding.EncodeToString(hash[:8]), TenantID: key.tenant}
		}
	}
	if found.Name == "" {
		return Principal{}, errUnauthorized
	}
	return found, nil
}

func bearer(r *http.Request) string {
	scheme, token, _ := strings.Cut(r.Header.Get("Authorization"), " ")
	if !strings.EqualFold(scheme, "Bearer") {
		return ""
	}
	return strings.TrimSpace(token)
}

// Client tokens go to the browser. Each opens one session, or one place in the queue, and nothing
// else, so the browser can talk to the core without the host's API key.
const (
	kindSession = "s"
	kindTicket  = "q"
)

type clientTokens struct{ secret []byte }

func (c clientTokens) issue(kind string, id uuid.UUID, until time.Time) string {
	payload := kind + "." + id.String() + "." + strconv.FormatInt(until.Unix(), 10)
	return payload + "." + c.sign(payload)
}

func (c clientTokens) sign(payload string) string {
	mac := hmac.New(sha256.New, c.secret)
	mac.Write([]byte("voice-core client token\n" + payload))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func (c clientTokens) allows(token, kind string, id uuid.UUID, now time.Time) bool {
	at := strings.LastIndex(token, ".")
	if at < 0 || !hmac.Equal([]byte(c.sign(token[:at])), []byte(token[at+1:])) {
		return false
	}
	parts := strings.Split(token[:at], ".")
	if len(parts) != 3 || parts[0] != kind || parts[1] != id.String() {
		return false
	}
	until, err := strconv.ParseInt(parts[2], 10, 64)
	return err == nil && now.Unix() < until
}
