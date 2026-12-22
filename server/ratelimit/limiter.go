package ratelimit

import (
	"slices"
	"sync"
	"time"

	"github.com/googlebume/voice-call-core/server/internal/safego"
)

const defaultMaxKeys = 100_000

type Limiter interface {
	Allow(key string) bool
	Reset(key string)
}

type Config struct {
	Capacity   int
	RefillRate time.Duration
	TTL        time.Duration
	MaxKeys    int
}

type bucket struct {
	tokens     int
	lastRefill time.Time
	expiresAt  time.Time
}

type Memory struct {
	mu   sync.Mutex
	cfg  Config
	data map[string]*bucket
	done chan struct{}
	now  func() time.Time
}

func NewMemory(cfg Config) *Memory {
	if cfg.Capacity <= 0 {
		cfg.Capacity = 1
	}
	if cfg.RefillRate <= 0 {
		cfg.RefillRate = time.Minute
	}
	if cfg.TTL <= 0 {
		cfg.TTL = 5 * cfg.RefillRate
	}
	if cfg.MaxKeys <= 0 {
		cfg.MaxKeys = defaultMaxKeys
	}
	m := &Memory{
		cfg:  cfg,
		data: make(map[string]*bucket),
		done: make(chan struct{}),
		now:  time.Now,
	}
	ticker := time.NewTicker(cfg.RefillRate)
	go func() {
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				safego.Run(nil, "ratelimit cleanup", m.cleanup)
			case <-m.done:
				return
			}
		}
	}()
	return m
}

func (m *Memory) Allow(key string) bool {
	return m.AllowN(key, 1)
}

// AllowN atomically takes n tokens from the key's bucket: either all of them
// are available and consumed, or none are.
func (m *Memory) AllowN(key string, n int) bool {
	allowed, _ := m.take(key, n)
	return allowed
}

func (m *Memory) Reserve(key string) (bool, time.Duration) {
	return m.take(key, 1)
}

func (m *Memory) take(key string, n int) (bool, time.Duration) {
	if n <= 0 {
		return true, 0
	}
	now := m.now().UTC()
	m.mu.Lock()
	defer m.mu.Unlock()
	b, ok := m.data[key]
	if !ok {
		if len(m.data) >= m.cfg.MaxKeys {
			m.shrinkLocked(now)
		}
		b = &bucket{tokens: m.cfg.Capacity, lastRefill: now}
		m.data[key] = b
	}
	if refill := int(now.Sub(b.lastRefill) / m.cfg.RefillRate); refill > 0 {
		b.tokens = min(b.tokens+refill, m.cfg.Capacity)
		// Advance by whole refill periods so the partial period already
		// elapsed counts towards the next token instead of being dropped.
		b.lastRefill = b.lastRefill.Add(time.Duration(refill) * m.cfg.RefillRate)
		if b.tokens == m.cfg.Capacity {
			b.lastRefill = now
		}
	}
	b.expiresAt = now.Add(m.cfg.TTL)
	if b.tokens < n {
		missing := time.Duration(n-b.tokens) * m.cfg.RefillRate
		return false, max(b.lastRefill.Add(missing).Sub(now), 0)
	}
	b.tokens -= n
	return true, 0
}

func (m *Memory) Reset(key string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.data, key)
}

func (m *Memory) Close() {
	close(m.done)
}

func (m *Memory) cleanup() {
	now := m.now().UTC()
	m.mu.Lock()
	defer m.mu.Unlock()
	for key, b := range m.data {
		if now.After(b.expiresAt) {
			delete(m.data, key)
		}
	}
}

func (m *Memory) shrinkLocked(now time.Time) {
	for key, b := range m.data {
		if now.After(b.expiresAt) {
			delete(m.data, key)
		}
	}
	if len(m.data) < m.cfg.MaxKeys {
		return
	}
	type entry struct {
		key       string
		expiresAt time.Time
	}
	entries := make([]entry, 0, len(m.data))
	for key, b := range m.data {
		entries = append(entries, entry{key: key, expiresAt: b.expiresAt})
	}
	slices.SortFunc(entries, func(a, b entry) int {
		return a.expiresAt.Compare(b.expiresAt)
	})
	target := m.cfg.MaxKeys * 9 / 10
	for _, e := range entries[:len(entries)-target] {
		delete(m.data, e.key)
	}
}
