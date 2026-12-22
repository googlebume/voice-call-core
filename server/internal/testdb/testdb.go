// Package testdb gives every test its own empty database on a test server.
package testdb

import (
	"context"
	"net/url"
	"os"
	"strings"
	"testing"

	"github.com/google/uuid"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"

	store "github.com/googlebume/voice-call-core/server/postgres"
)

const variable = "VOICE_CORE_TEST_DATABASE_URL"

// New skips the test when no test server is set. The URL must name a user that may create databases.
func New(t *testing.T) *store.Store {
	t.Helper()
	raw := os.Getenv(variable)
	if raw == "" {
		t.Skip(variable + " is not set")
	}
	address, err := url.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	admin, err := gorm.Open(postgres.Open(raw), &gorm.Config{Logger: logger.Discard})
	if err != nil {
		t.Fatal(err)
	}
	name := "voice_core_test_" + strings.ReplaceAll(uuid.NewString(), "-", "")
	if err := admin.Exec("CREATE DATABASE " + name).Error; err != nil {
		t.Fatal(err)
	}
	address.Path = "/" + name
	db, err := store.Open(address.String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = db.Close()
		if err := admin.Exec("DROP DATABASE " + name + " WITH (FORCE)").Error; err != nil {
			t.Log(err)
		}
		if pool, err := admin.DB(); err == nil {
			_ = pool.Close()
		}
	})
	if err := db.Migrate(context.Background()); err != nil {
		t.Fatal(err)
	}
	return db
}
