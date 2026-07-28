package ratelimit

import (
	"sync"
	"time"
)

type Limiter interface {
	Allow(key string) bool
	Reset(key string)
}

type Config struct {
	Capacity   int
	RefillRate time.Duration
	TTL        time.Duration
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
	m := &Memory{
		cfg:  cfg,
		data: make(map[string]*bucket),
		done: make(chan struct{}),
	}
	ticker := time.NewTicker(cfg.RefillRate)
	go func() {
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				m.cleanup()
			case <-m.done:
				return
			}
		}
	}()
	return m
}

func (m *Memory) Allow(key string) bool {
	now := time.Now().UTC()
	m.mu.Lock()
	defer m.mu.Unlock()
	b, ok := m.data[key]
	if !ok {
		m.data[key] = &bucket{
			tokens:     m.cfg.Capacity - 1,
			lastRefill: now,
			expiresAt:  now.Add(m.cfg.TTL),
		}
		return true
	}
	elapsed := now.Sub(b.lastRefill)
	if elapsed >= m.cfg.RefillRate {
		refill := int(elapsed / m.cfg.RefillRate)
		b.tokens += refill
		if b.tokens > m.cfg.Capacity {
			b.tokens = m.cfg.Capacity
		}
		b.lastRefill = now
	}
	b.expiresAt = now.Add(m.cfg.TTL)
	if b.tokens <= 0 {
		return false
	}
	b.tokens--
	return true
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
	now := time.Now().UTC()
	m.mu.Lock()
	defer m.mu.Unlock()
	for key, b := range m.data {
		if now.After(b.expiresAt) {
			delete(m.data, key)
		}
	}
}
