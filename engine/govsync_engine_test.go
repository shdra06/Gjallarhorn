package engine

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/shdra06/Gjallarhorn/engine/govsync"
	"github.com/shdra06/Gjallarhorn/engine/policy"
	"github.com/shdra06/Gjallarhorn/engine/recorder"
)

// bifrostKeys is a tiny stand-in for Bifrost's virtual key API.
type bifrostKeys struct {
	mu     sync.Mutex
	active map[string]bool   // id -> is_active
	value  map[string]string // id -> key value
	srv    *httptest.Server
}

func newBifrostKeys(t *testing.T) *bifrostKeys {
	t.Helper()
	b := &bifrostKeys{
		active: map[string]bool{"id-priya": true, "id-support": true, "id-research": true, "id-chat": true},
		value:  map[string]string{"id-priya": "vk-priya", "id-support": "vk-support", "id-research": "vk-research", "id-chat": "vk-chat"},
	}
	b.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if u, p, ok := r.BasicAuth(); !ok || u != "admin" || p != "pw" {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}
		b.mu.Lock()
		defer b.mu.Unlock()
		if r.Method == http.MethodGet {
			var list []map[string]any
			for id, v := range b.value {
				list = append(list, map[string]any{"id": id, "value": v, "is_active": b.active[id]})
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"virtual_keys": list})
			return
		}
		var body struct {
			IsActive bool `json:"is_active"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		b.active[strings.TrimPrefix(r.URL.Path, "/api/governance/virtual-keys/")] = body.IsActive
		w.WriteHeader(http.StatusOK)
	}))
	t.Cleanup(b.srv.Close)
	return b
}

func (b *bifrostKeys) isActive(id string) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.active[id]
}

func (b *bifrostKeys) config() *govsync.Config {
	return &govsync.Config{Enabled: true, BaseURL: b.srv.URL, Username: "admin", Password: "pw", Timeout: "2s"}
}

func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func governanceEvents(e *Engine) []recorder.Event {
	var out []recorder.Event
	for _, ev := range e.Recorder().Recent(1000) {
		if ev.Type == recorder.TypeGovernance {
			out = append(out, ev)
		}
	}
	return out
}

func syncedEngine(t *testing.T, b *bifrostKeys, edit func(*Config)) *Engine {
	t.Helper()
	cfg := testConfig()
	cfg.GovernanceSync = b.config()
	if edit != nil {
		edit(&cfg)
	}
	e, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { e.Close() })
	return e
}

func TestLockdownSwitchesOffTheAgentsKeyInBifrost(t *testing.T) {
	b := newBifrostKeys(t)
	e := syncedEngine(t, b, nil)

	entry, err := e.Lock("agent:research", "test", "human:priya", false, "", time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	// The engine lockdown holds at once, whatever Bifrost is doing.
	mustDeny(t, "locked", policy.CodeLockdown, e.Check(Request{Plane: policy.PlaneLLM, Target: "m", VirtualKey: "vk-research"}))
	if !strings.HasPrefix(entry.Governance, "pending") && !strings.HasPrefix(entry.Governance, "key off") {
		t.Fatalf("entry.Governance = %q", entry.Governance)
	}
	waitFor(t, "research's key to be off", func() bool { return !b.isActive("id-research") })
	for _, id := range []string{"id-priya", "id-support", "id-chat"} {
		if !b.isActive(id) {
			t.Fatalf("%s must stay on", id)
		}
	}
	waitFor(t, "the status", func() bool {
		l := e.Lockdowns()
		return len(l) == 1 && l[0].Governance == "key off in Bifrost: id-research"
	})
	waitFor(t, "the flight recorder note", func() bool { return len(governanceEvents(e)) == 1 })
	ev := governanceEvents(e)[0]
	if ev.Note["principal"] != "agent:research" || ev.Note["action"] != "disable" || ev.Note["status"] != "ok" || ev.Note["keys"] != "id-research" {
		t.Fatalf("note = %v", ev.Note)
	}

	if ok, err := e.Unlock("agent:research", "human:priya"); !ok || err != nil {
		t.Fatalf("unlock: %v %v", ok, err)
	}
	if !b.isActive("id-research") {
		t.Fatal("the key must be back on when Unlock returns")
	}
}

func TestServiceLockdownStaysInsideGjallarhorn(t *testing.T) {
	b := newBifrostKeys(t)
	e := syncedEngine(t, b, nil)
	if _, err := e.Lock("service:customer-chat", "test", "human:priya", false, "", time.Time{}); err != nil {
		t.Fatal(err)
	}
	if l := e.Lockdowns(); len(l) != 1 || l[0].Governance != "" {
		t.Fatalf("lockdowns = %+v", l)
	}
	time.Sleep(50 * time.Millisecond)
	if !b.isActive("id-chat") || len(governanceEvents(e)) != 0 {
		t.Fatal("only agents' keys are switched off")
	}
}

func TestRuleLockdownSwitchesOffTheKey(t *testing.T) {
	b := newBifrostKeys(t)
	e := syncedEngine(t, b, nil)
	res := e.Check(Request{Plane: policy.PlaneMCP, Target: "shell.exec", VirtualKey: "vk-research"})
	if !res.Locked {
		t.Fatal("the rule must lock research")
	}
	waitFor(t, "research's key to be off", func() bool { return !b.isActive("id-research") })
}

func TestTimedLockdownSwitchesTheKeyBackOn(t *testing.T) {
	b := newBifrostKeys(t)
	e := syncedEngine(t, b, nil)
	if _, err := e.Lock("agent:research", "test", "human:priya", false, "", time.Now().Add(150*time.Millisecond)); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "research's key to be off", func() bool { return !b.isActive("id-research") })
	waitFor(t, "research's key to be back on", func() bool { return b.isActive("id-research") })
	if e.IsLocked("agent:research") {
		t.Fatal("the lockdown must have ended")
	}
}

func TestUnreachableBifrostDoesNotStopTheLockdown(t *testing.T) {
	e := syncedEngine(t, newBifrostKeys(t), func(c *Config) {
		c.GovernanceSync.BaseURL = "http://127.0.0.1:1"
	})
	start := time.Now()
	if _, err := e.Lock("agent:research", "test", "human:priya", false, "", time.Time{}); err != nil {
		t.Fatal(err)
	}
	if d := time.Since(start); d > 100*time.Millisecond {
		t.Fatalf("lock took %v", d)
	}
	mustDeny(t, "locked", policy.CodeLockdown, e.Check(Request{Plane: policy.PlaneLLM, Target: "m", VirtualKey: "vk-research"}))
	waitFor(t, "the error note", func() bool {
		ev := governanceEvents(e)
		return len(ev) == 1 && ev[0].Note["status"] == "error"
	})
	if l := e.Lockdowns(); !strings.HasPrefix(l[0].Governance, "failed: ") {
		t.Fatalf("governance = %q", l[0].Governance)
	}
}

func TestPersistedLockdownIsMirroredAfterRestart(t *testing.T) {
	b := newBifrostKeys(t)
	dir := t.TempDir()
	path := filepath.Join(dir, "lockdowns.json")
	e1, err := New(func() Config { c := testConfig(); c.LockdownFile = path; return c }())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e1.Lock("agent:research", "test", "human:priya", false, "", time.Time{}); err != nil {
		t.Fatal(err)
	}
	e1.Close()
	syncedEngine(t, b, func(c *Config) { c.LockdownFile = path })
	waitFor(t, "research's key to be off", func() bool { return !b.isActive("id-research") })
}

func TestMonitorOnlyModeNeverSwitchesKeysOff(t *testing.T) {
	b := newBifrostKeys(t)
	e := syncedEngine(t, b, nil)
	e.SetEnforcing(false, "test")
	if _, err := e.Lock("agent:research", "test", "human:priya", false, "", time.Time{}); err != nil {
		t.Fatal(err)
	}
	time.Sleep(50 * time.Millisecond)
	if !b.isActive("id-research") {
		t.Fatal("monitor-only mode blocks nothing, in Bifrost either")
	}
	e.SetEnforcing(true, "test")
	waitFor(t, "research's key to be off", func() bool { return !b.isActive("id-research") })
	e.SetEnforcing(false, "test")
	if !b.isActive("id-research") {
		t.Fatal("back to monitor-only: the key must be on again")
	}
}

func TestBadGovernanceSyncConfigIsRejected(t *testing.T) {
	cfg := testConfig()
	cfg.GovernanceSync = &govsync.Config{Enabled: true, BaseURL: "not a url"}
	if _, err := New(cfg); err == nil {
		t.Fatal("a bad base_url must be rejected")
	}
	cfg.GovernanceSync = &govsync.Config{Enabled: false, BaseURL: "not a url"}
	e, err := New(cfg)
	if err != nil {
		t.Fatal("a disabled sync is ignored")
	}
	e.Close()
	parsed, err := ParseConfig([]byte(`{"governance_sync":{"enabled":true,"base_url":"http://127.0.0.1:8080","username":"env:U","password":"env:P","timeout":"2s"}}`))
	if err != nil || parsed.GovernanceSync == nil || parsed.GovernanceSync.Username != "env:U" {
		t.Fatalf("parse: %+v %v", parsed.GovernanceSync, err)
	}
}
