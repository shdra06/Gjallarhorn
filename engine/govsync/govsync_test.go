package govsync

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/shdra06/Gjallarhorn/engine/identity"
)

// fakeBifrost stands in for Bifrost's governance API.
type fakeBifrost struct {
	mu     sync.Mutex
	keys   []virtualKey
	puts   []string // "id=true|false"
	fail   int      // status to answer every request with, when not 0
	block  chan struct{}
	server *httptest.Server
}

func newFake(t *testing.T) *fakeBifrost {
	t.Helper()
	f := &fakeBifrost{}
	add := func(id, value string) {
		on := true
		f.keys = append(f.keys, virtualKey{ID: id, Name: id, Value: value, IsActive: &on})
	}
	add("vk-priya", "sk-priya")
	add("vk-research", "sk-research")
	add("vk-billing", "sk-billing")
	add("vk-shared", "sk-shared")
	add("vk-chat", "sk-chat")
	f.server = httptest.NewServer(http.HandlerFunc(f.serve))
	t.Cleanup(func() {
		f.mu.Lock()
		if f.block != nil {
			close(f.block)
			f.block = nil
		}
		f.mu.Unlock()
		f.server.Close()
	})
	return f
}

func (f *fakeBifrost) serve(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	block, fail := f.block, f.fail
	f.mu.Unlock()
	if block != nil {
		<-block
	}
	if fail != 0 {
		http.Error(w, `{"error":"nope"}`, fail)
		return
	}
	if u, p, ok := r.BasicAuth(); !ok || u != "admin" || p != "pw" {
		http.Error(w, `{"error":"Unauthorized"}`, http.StatusUnauthorized)
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	switch {
	case r.Method == http.MethodGet && r.URL.Path == "/api/governance/virtual-keys":
		_ = json.NewEncoder(w).Encode(map[string]any{"virtual_keys": f.keys, "count": len(f.keys)})
	case r.Method == http.MethodPut && strings.HasPrefix(r.URL.Path, "/api/governance/virtual-keys/"):
		id := strings.TrimPrefix(r.URL.Path, "/api/governance/virtual-keys/")
		var body struct {
			IsActive *bool `json:"is_active"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.IsActive == nil {
			http.Error(w, "bad body", http.StatusBadRequest)
			return
		}
		for i := range f.keys {
			if f.keys[i].ID == id {
				v := *body.IsActive
				f.keys[i].IsActive = &v
				f.puts = append(f.puts, id+"="+map[bool]string{true: "true", false: "false"}[v])
				_ = json.NewEncoder(w).Encode(map[string]any{"message": "ok"})
				return
			}
		}
		http.Error(w, "Virtual key not found", http.StatusNotFound)
	default:
		http.NotFound(w, r)
	}
}

func (f *fakeBifrost) active(id string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, k := range f.keys {
		if k.ID == id {
			return k.active()
		}
	}
	return false
}

func (f *fakeBifrost) setActive(id string, on bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for i := range f.keys {
		if f.keys[i].ID == id {
			f.keys[i].IsActive = &on
		}
	}
}

func (f *fakeBifrost) putCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.puts)
}

func principals() []identity.PrincipalConfig {
	return []identity.PrincipalConfig{
		{ID: "human:priya", Kind: identity.KindHuman, VirtualKeys: []string{"sk-priya", "sk-shared"}},
		{ID: "service:customer-chat", Kind: identity.KindService, VirtualKeys: []string{"sk-chat"}},
		{ID: "agent:research", Kind: identity.KindAgent, VirtualKeys: []string{"sk-research", "sk-shared"}},
		{ID: "agent:billing", Kind: identity.KindAgent, VirtualKeys: []string{identity.Fingerprint("sk-billing")}},
		{ID: "agent:keyless", Kind: identity.KindAgent},
	}
}

type results struct {
	mu  sync.Mutex
	all []Result
	ch  chan Result
}

func newResults() *results { return &results{ch: make(chan Result, 64)} }

func (r *results) add(x Result) {
	r.mu.Lock()
	r.all = append(r.all, x)
	r.mu.Unlock()
	r.ch <- x
}

func (r *results) next(t *testing.T) Result {
	t.Helper()
	select {
	case x := <-r.ch:
		return x
	case <-time.After(5 * time.Second):
		t.Fatal("no sync result")
		return Result{}
	}
}

func newSyncer(t *testing.T, f *fakeBifrost, rs *results) *Syncer {
	t.Helper()
	s, err := New(Config{Enabled: true, BaseURL: f.server.URL + "/", Username: "admin", Password: "pw", Timeout: "2s"}, principals(), rs.add)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	return s
}

func TestOwnKeysOnlyAgentsAndNeverShared(t *testing.T) {
	own, err := ownKeys(principals())
	if err != nil {
		t.Fatal(err)
	}
	if len(own) != 3 {
		t.Fatalf("only agents are covered, got %v", own)
	}
	if !own["agent:research"][identity.Fingerprint("sk-research")] || own["agent:research"][identity.Fingerprint("sk-shared")] {
		t.Fatalf("research must own its key but not the shared one: %v", own["agent:research"])
	}
	if !own["agent:billing"][identity.Fingerprint("sk-billing")] {
		t.Fatal("a key given as a fingerprint is still the agent's own")
	}
	if len(own["agent:keyless"]) != 0 {
		t.Fatal("keyless agent owns nothing")
	}
	if _, err := ownKeys([]identity.PrincipalConfig{{ID: "agent:x", Kind: identity.KindAgent, VirtualKeys: []string{"sha256:zz"}}}); err == nil {
		t.Fatal("a bad fingerprint must be rejected")
	}
}

func TestLockSwitchesOffOnlyTheAgentsOwnKeyAndUnlockSwitchesItBack(t *testing.T) {
	f := newFake(t)
	rs := newResults()
	s := newSyncer(t, f, rs)

	s.Lock("agent:research")
	r := rs.next(t)
	if r.Err != nil || r.Action != ActionDisable || strings.Join(r.Changed, ",") != "vk-research" {
		t.Fatalf("lock result: %+v", r)
	}
	if f.active("vk-research") {
		t.Fatal("research's own key must be off")
	}
	for _, id := range []string{"vk-priya", "vk-shared", "vk-billing", "vk-chat"} {
		if !f.active(id) {
			t.Fatalf("%s must stay on", id)
		}
	}
	if got := s.Status("agent:research"); got != "key off in Bifrost: vk-research" {
		t.Fatalf("status = %q", got)
	}

	s.Unlock("agent:research", 3*time.Second)
	if !f.active("vk-research") {
		t.Fatal("unlock must switch the key back on before it returns")
	}
	r = rs.next(t)
	if r.Action != ActionEnable || r.Summary() != "key back on in Bifrost: vk-research" {
		t.Fatalf("unlock result: %+v (%s)", r, r.Summary())
	}
}

func TestFingerprintConfiguredKeyIsFound(t *testing.T) {
	f := newFake(t)
	rs := newResults()
	s := newSyncer(t, f, rs)
	s.Lock("agent:billing")
	if r := rs.next(t); r.Err != nil || len(r.Changed) != 1 {
		t.Fatalf("result: %+v", r)
	}
	if f.active("vk-billing") {
		t.Fatal("billing's key must be off")
	}
}

func TestHumansServicesAndUnknownPrincipalsAreLeftAlone(t *testing.T) {
	f := newFake(t)
	rs := newResults()
	s := newSyncer(t, f, rs)
	for _, p := range []string{"human:priya", "service:customer-chat", "agent:nobody"} {
		if s.Covers(p) {
			t.Fatalf("%s must not be covered", p)
		}
		s.Lock(p)
		s.Unlock(p, time.Second)
	}
	if f.putCount() != 0 || s.Status("human:priya") != "" {
		t.Fatal("no key may be touched for a non-agent")
	}
}

func TestKeylessAgentIsReportedWithoutCallingBifrost(t *testing.T) {
	f := newFake(t)
	rs := newResults()
	s := newSyncer(t, f, rs)
	s.Lock("agent:keyless")
	r := rs.next(t)
	if !r.NoKey || !strings.Contains(r.Summary(), "no virtual key of its own") {
		t.Fatalf("result: %+v", r)
	}
	if f.putCount() != 0 {
		t.Fatal("nothing to change")
	}
}

func TestKeyAlreadyOffBeforeTheLockStaysOff(t *testing.T) {
	f := newFake(t)
	rs := newResults()
	s := newSyncer(t, f, rs)
	f.setActive("vk-research", false) // an admin switched it off in Bifrost
	s.Lock("agent:research")
	r := rs.next(t)
	if len(r.Changed) != 0 || r.Summary() != "key already off in Bifrost: vk-research" {
		t.Fatalf("lock result: %+v (%s)", r, r.Summary())
	}
	s.Unlock("agent:research", 3*time.Second)
	if f.active("vk-research") {
		t.Fatal("a key that was off before the lockdown must stay off")
	}
	if got := s.Status("agent:research"); got != "no key to switch back on" {
		t.Fatalf("unlock status: %s", got)
	}
	select {
	case r := <-rs.ch:
		t.Fatalf("an unlock with nothing to restore is not reported: %+v", r)
	default:
	}
}

func TestUnlockLeavesKeysItNeverTouched(t *testing.T) {
	f := newFake(t)
	rs := newResults()
	s := newSyncer(t, f, rs)
	f.setActive("vk-research", false)
	s.Unlock("agent:research", 3*time.Second) // e.g. a lockdown made in monitor-only mode
	if f.active("vk-research") || f.putCount() != 0 {
		t.Fatal("a key this syncer did not switch off must be left alone")
	}
}

func TestAdoptedLockdownComesBackOnAfterRestart(t *testing.T) {
	f := newFake(t)
	rs := newResults()
	s := newSyncer(t, f, rs)
	f.setActive("vk-research", false) // switched off before the restart
	s.LockWhenReady([]string{"agent:research", "agent:billing"}, time.Second, func(p string) bool { return p == "agent:research" })
	if r := rs.next(t); r.Principal != "agent:research" || len(r.Unchanged) != 1 {
		t.Fatalf("result: %+v", r)
	}
	s.Unlock("agent:research", 3*time.Second)
	if !f.active("vk-research") {
		t.Fatal("the key of a lockdown mirrored after a restart must come back on with the unlock")
	}
	if !f.active("vk-billing") {
		t.Fatal("a principal no longer wanted must not be locked")
	}
}

func TestEnableFindsKeyAlreadyOn(t *testing.T) {
	f := newFake(t)
	rs := newResults()
	s := newSyncer(t, f, rs)
	s.Lock("agent:research")
	rs.next(t)
	f.setActive("vk-research", true) // an admin switched it back on by hand
	s.Unlock("agent:research", 3*time.Second)
	if r := rs.next(t); len(r.Unchanged) != 1 || r.Err != nil || f.putCount() != 1 {
		t.Fatalf("result: %+v, puts %d", r, f.putCount())
	}
}

func TestLockingTwiceStillSwitchesBackOn(t *testing.T) {
	f := newFake(t)
	rs := newResults()
	s := newSyncer(t, f, rs)
	s.Lock("agent:research")
	rs.next(t)
	s.Lock("agent:research") // e.g. a rule fires after an operator lock
	if r := rs.next(t); r.Err != nil || len(r.Unchanged) != 1 {
		t.Fatalf("second lock: %+v", r)
	}
	s.Unlock("agent:research", 3*time.Second)
	if !f.active("vk-research") {
		t.Fatal("the key this syncer switched off must come back on")
	}
}

func TestLockThenQuickUnlockEndsOn(t *testing.T) {
	f := newFake(t)
	rs := newResults()
	s := newSyncer(t, f, rs)
	s.Lock("agent:research")
	s.Unlock("agent:research", 3*time.Second) // queued behind the lock: order is kept
	if !f.active("vk-research") {
		t.Fatal("the last word must win")
	}
}

func TestAuthFailureIsReported(t *testing.T) {
	f := newFake(t)
	rs := newResults()
	s, err := New(Config{Enabled: true, BaseURL: f.server.URL, Username: "admin", Password: "wrong"}, principals(), rs.add)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	s.Lock("agent:research")
	r := rs.next(t)
	if r.Err == nil || !strings.Contains(r.Err.Error(), "HTTP 401") || !strings.HasPrefix(s.Status("agent:research"), "failed: ") {
		t.Fatalf("result: %+v, status %q", r, s.Status("agent:research"))
	}
	if strings.Contains(r.Err.Error(), "wrong") {
		t.Fatal("the password must never appear in an error")
	}
}

func TestUpdateFailureIsReported(t *testing.T) {
	f := newFake(t)
	rs := newResults()
	s := newSyncer(t, f, rs)
	// The key list is fine but the key vanished before the update.
	f.mu.Lock()
	f.keys = append(f.keys, virtualKey{ID: "", Value: "sk-research"}) // ignored: no id
	f.mu.Unlock()
	if err := s.setActive(t.Context(), "vk-gone", false); err == nil || !strings.Contains(err.Error(), "HTTP 404") {
		t.Fatalf("err = %v", err)
	}
	f.mu.Lock()
	f.fail = http.StatusInternalServerError
	f.mu.Unlock()
	s.Lock("agent:research")
	if r := rs.next(t); r.Err == nil || !strings.Contains(r.Err.Error(), "HTTP 500") {
		t.Fatalf("result: %+v", r)
	}
}

func TestPutErrorKeepsMemoryForRetry(t *testing.T) {
	f := newFake(t)
	rs := newResults()
	s := newSyncer(t, f, rs)
	s.Lock("agent:research")
	rs.next(t)
	// Bifrost refuses the update but still lists the key: the enable fails and is reported.
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPut {
			http.Error(w, "read only", http.StatusForbidden)
			return
		}
		f.serve(w, r)
	}))
	defer srv.Close()
	s.base = srv.URL
	s.Unlock("agent:research", 3*time.Second)
	if r := rs.next(t); r.Err == nil || !strings.Contains(r.Err.Error(), "HTTP 403") {
		t.Fatalf("result: %+v", r)
	}
	s.base = f.server.URL
	s.Unlock("agent:research", 3*time.Second)
	if !f.active("vk-research") {
		t.Fatal("a retried unlock must switch the key back on")
	}
}

func TestUnreachableBifrostNeverSlowsTheLock(t *testing.T) {
	f := newFake(t)
	f.mu.Lock()
	f.block = make(chan struct{})
	f.mu.Unlock()
	rs := newResults()
	s, err := New(Config{Enabled: true, BaseURL: f.server.URL, Username: "admin", Password: "pw", Timeout: "200ms"}, principals(), rs.add)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	start := time.Now()
	s.Lock("agent:research")
	if d := time.Since(start); d > 50*time.Millisecond {
		t.Fatalf("Lock took %v; it must not wait for Bifrost", d)
	}
	if !strings.HasPrefix(s.Status("agent:research"), "pending") {
		t.Fatalf("status = %q", s.Status("agent:research"))
	}
	if r := rs.next(t); r.Err == nil {
		t.Fatal("a hung Bifrost must time out with an error")
	}
	// Unlock waits, but no longer than it is told to.
	start = time.Now()
	s.Unlock("agent:research", 50*time.Millisecond)
	if d := time.Since(start); d > time.Second {
		t.Fatalf("Unlock waited %v", d)
	}
}

func TestQueueFullIsReported(t *testing.T) {
	f := newFake(t)
	f.mu.Lock()
	f.block = make(chan struct{})
	f.mu.Unlock()
	var mu sync.Mutex
	var full int
	s, err := New(Config{Enabled: true, BaseURL: f.server.URL, Username: "admin", Password: "pw", Timeout: "5s"}, principals(), func(r Result) {
		if r.Err != nil && strings.Contains(r.Err.Error(), "too many") {
			mu.Lock()
			full++
			mu.Unlock()
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 300; i++ {
		s.Lock("agent:research")
	}
	mu.Lock()
	got := full
	mu.Unlock()
	if got == 0 {
		t.Fatal("an overflowing queue must be reported, not block")
	}
	f.mu.Lock()
	close(f.block)
	f.block = nil
	f.mu.Unlock()
	s.Close()
}

func TestLockWhenReadyWaitsForBifrost(t *testing.T) {
	f := newFake(t)
	f.mu.Lock()
	f.fail = http.StatusServiceUnavailable
	f.mu.Unlock()
	rs := newResults()
	s := newSyncer(t, f, rs)
	s.retry = 20 * time.Millisecond
	s.LockWhenReady([]string{"human:priya", "agent:research"}, 5*time.Second, nil)
	s.LockWhenReady([]string{"human:priya"}, time.Second, nil) // nothing to do
	time.Sleep(60 * time.Millisecond)
	if f.putCount() != 0 {
		t.Fatal("nothing may happen while Bifrost is down")
	}
	f.mu.Lock()
	f.fail = 0
	f.mu.Unlock()
	if r := rs.next(t); r.Err != nil || r.Principal != "agent:research" {
		t.Fatalf("result: %+v", r)
	}
	if f.active("vk-research") {
		t.Fatal("the persisted lockdown must be mirrored once Bifrost answers")
	}
}

func TestLockWhenReadyStopsOnClose(t *testing.T) {
	f := newFake(t)
	f.mu.Lock()
	f.fail = http.StatusServiceUnavailable
	f.mu.Unlock()
	s, err := New(Config{Enabled: true, BaseURL: f.server.URL, Username: "admin", Password: "pw"}, principals(), nil)
	if err != nil {
		t.Fatal(err)
	}
	s.retry = time.Hour
	s.LockWhenReady([]string{"agent:research"}, time.Hour, nil)
	time.Sleep(30 * time.Millisecond)
	done := make(chan struct{})
	go func() { s.Close(); close(done) }()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("Close must stop the wait")
	}
}

func TestBadListIsReported(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte("<html>")) }))
	defer srv.Close()
	rs := newResults()
	s, err := New(Config{Enabled: true, BaseURL: srv.URL}, principals(), rs.add)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	s.Lock("agent:research")
	if r := rs.next(t); r.Err == nil || !strings.Contains(r.Err.Error(), "virtual key list") {
		t.Fatalf("result: %+v", r)
	}
	if _, err := s.do(t.Context(), "BAD METHOD", "/", nil); err == nil {
		t.Fatal("a bad request must fail")
	}
	if _, err := s.do(t.Context(), http.MethodPut, "/", func() {}); err == nil {
		t.Fatal("an unencodable body must fail")
	}
	s.base = "http://127.0.0.1:1"
	if _, err := s.list(t.Context()); err == nil {
		t.Fatal("an unreachable Bifrost must fail")
	}
}

func TestLongErrorBodiesAreCut(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, strings.Repeat("x", 1000), http.StatusBadGateway)
	}))
	defer srv.Close()
	s, err := New(Config{Enabled: true, BaseURL: srv.URL}, principals(), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	_, err = s.list(t.Context())
	if err == nil || len(err.Error()) > 300 {
		t.Fatalf("err = %v", err)
	}
}

func TestConfigChecks(t *testing.T) {
	t.Setenv("GJ_TEST_BF_USER", "admin")
	t.Setenv("GJ_TEST_BF_PASS", "pw")
	s, err := New(Config{Enabled: true, BaseURL: "http://127.0.0.1:8080", Username: "env:GJ_TEST_BF_USER", Password: "env:GJ_TEST_BF_PASS"}, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if s.user != "admin" || s.pass != "pw" || s.Timeout() != DefaultTimeout {
		t.Fatal("env: references and the default timeout must apply")
	}
	s.Close()
	s.Close() // twice is fine
	bad := []Config{
		{BaseURL: ""},
		{BaseURL: "ftp://x"},
		{BaseURL: "http://"},
		{BaseURL: "http://x", Timeout: "soon"},
		{BaseURL: "http://x", Timeout: "2h"},
		{BaseURL: "http://x", Username: "admin"},
		{BaseURL: "http://x", Username: "admin", Password: "env:GJ_TEST_NOT_SET_ANYWHERE"},
	}
	for _, c := range bad {
		if _, err := New(c, nil, nil); err == nil {
			t.Errorf("config %+v must be rejected", c)
		}
	}
	if _, err := New(Config{BaseURL: "http://x"}, []identity.PrincipalConfig{{ID: "agent:a", Kind: identity.KindAgent, VirtualKeys: []string{" "}}}, nil); err == nil {
		t.Error("a bad key must be rejected")
	}
}

func TestSummaries(t *testing.T) {
	cases := map[string]Result{
		"no matching key found in Bifrost": {Action: ActionDisable},
		"no key to switch back on":         {Action: ActionEnable},
		"key back on in Bifrost: a":        {Action: ActionEnable, Changed: []string{"a"}},
	}
	for want, r := range cases {
		if got := r.Summary(); got != want {
			t.Errorf("Summary() = %q, want %q", got, want)
		}
	}
}
