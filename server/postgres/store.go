// Package postgres keeps sessions, transcripts, usage, the queue, calls and undelivered events.
// Everything lives in the voice_core schema, so the store can share a database with the host.
//
// Every state change goes through a transaction that locks the row, reads it, changes it and saves
// it. So several server processes may run at once, and "the person hung up" and "the agent ended
// the call" cannot overwrite each other.
package postgres

import (
	"context"
	"embed"
	"errors"
	"fmt"
	"io/fs"
	"time"

	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
	"gorm.io/gorm/logger"

	"github.com/googlebume/voice-call-core/server/fault"
)

//go:embed migrations/*.sql
var migrations embed.FS

type Store struct {
	db *gorm.DB
	// Now stamps the rows. Replace it together with engine.Options.Now, before the first use.
	Now func() time.Time
}

func Open(dsn string) (*Store, error) {
	db, err := gorm.Open(postgres.Open(dsn), &gorm.Config{Logger: logger.Default.LogMode(logger.Silent), SkipDefaultTransaction: true})
	if err != nil {
		return nil, fmt.Errorf("open database: %w", err)
	}
	return New(db), nil
}

// New uses the host's own connection.
func New(db *gorm.DB) *Store {
	s := &Store{Now: time.Now}
	// gorm stamps updated_at itself. It must use the same clock, and no more digits than the
	// database keeps: rows are compared by this time.
	s.db = db.Session(&gorm.Session{NowFunc: func() time.Time { return s.Now().UTC().Truncate(time.Microsecond) }})
	return s
}

func (s *Store) Ping(ctx context.Context) error {
	db, err := s.db.DB()
	if err != nil {
		return err
	}
	return db.PingContext(ctx)
}

func (s *Store) Close() error {
	db, err := s.db.DB()
	if err != nil {
		return err
	}
	return db.Close()
}

// Migrate brings the schema up to date. It is safe to call from every process at start.
func (s *Store) Migrate(ctx context.Context) error {
	names, err := fs.Glob(migrations, "migrations/*.sql")
	if err != nil {
		return err
	}
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		for _, statement := range []string{
			`SELECT pg_advisory_xact_lock(hashtextextended('voice-core:migrate', 0))`,
			`CREATE SCHEMA IF NOT EXISTS voice_core`,
			`CREATE TABLE IF NOT EXISTS voice_core.migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`,
		} {
			if err := tx.Exec(statement).Error; err != nil {
				return fmt.Errorf("prepare migrations: %w", err)
			}
		}
		var applied []string
		if err := tx.Raw(`SELECT name FROM voice_core.migrations`).Scan(&applied).Error; err != nil {
			return fmt.Errorf("read migrations: %w", err)
		}
		done := map[string]bool{}
		for _, name := range applied {
			done[name] = true
		}
		for _, name := range names {
			if done[name] {
				continue
			}
			body, err := migrations.ReadFile(name)
			if err != nil {
				return err
			}
			// Without arguments the driver sends the file as is, with all its statements.
			if err := tx.Session(&gorm.Session{PrepareStmt: false}).Exec(string(body)).Error; err != nil {
				return fmt.Errorf("apply %s: %w", name, err)
			}
			if err := tx.Exec(`INSERT INTO voice_core.migrations (name) VALUES (?)`, name).Error; err != nil {
				return fmt.Errorf("record %s: %w", name, err)
			}
		}
		return nil
	})
}

func (s *Store) tx(ctx context.Context, fn func(tx *gorm.DB) error) error {
	return s.db.WithContext(ctx).Transaction(fn)
}

// mutate locks one row, lets fn change it and saves it with its events.
func mutate[T any](ctx context.Context, s *Store, id any, touch func(*T, time.Time), fn func(*T) ([]Event, error)) (*T, error) {
	var row T
	err := s.tx(ctx, func(tx *gorm.DB) error {
		if err := first(tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("id = ?", id), &row); err != nil {
			return err
		}
		events, err := fn(&row)
		if err != nil {
			return err
		}
		touch(&row, s.Now().UTC())
		if err := tx.Save(&row).Error; err != nil {
			return fmt.Errorf("save: %w", err)
		}
		return enqueue(tx, events)
	})
	if err != nil {
		return nil, err
	}
	return &row, nil
}

func first(query *gorm.DB, into any) error {
	err := query.Take(into).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return fault.ErrNotFound
	}
	return err
}

func lockTenant(tx *gorm.DB, tenantID string) error {
	return tx.Exec(`SELECT pg_advisory_xact_lock(hashtextextended('voice-core:tenant:' || ?::text, 0))`, tenantID).Error
}
