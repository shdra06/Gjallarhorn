package agents

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/shdra06/Gjallarhorn/demo/internal/gateway"
)

// liveGateway answers model calls from a script, one reply per call, and records every call.
type liveGateway struct {
	mu      sync.Mutex
	replies []string
	calls   []string
	prompts [][]gateway.Message
	deny    map[string]bool
}

func (g *liveGateway) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	var req struct {
		Model    string            `json:"model"`
		Messages []gateway.Message `json:"messages"`
		Function struct {
			Name      string `json:"name"`
			Arguments string `json:"arguments"`
		} `json:"function"`
	}
	_ = json.Unmarshal(body, &req)
	g.mu.Lock()
	defer g.mu.Unlock()
	switch {
	case strings.HasPrefix(r.URL.Path, "/v1/chat/completions"):
		g.calls = append(g.calls, "model "+req.Model)
		g.prompts = append(g.prompts, req.Messages)
		reply := "done"
		if len(g.replies) > 0 {
			reply, g.replies = g.replies[0], g.replies[1:]
		}
		msg := map[string]any{"content": reply}
		// "TOOLCALL <name> <json>" answers with a native tool call, as a model that was offered
		// Bifrost's MCP tools would.
		if rest, ok := strings.CutPrefix(reply, "TOOLCALL "); ok {
			name, args, _ := strings.Cut(rest, " ")
			msg = map[string]any{"content": "", "tool_calls": []any{map[string]any{
				"id": "call-1", "type": "function", "function": map[string]string{"name": name, "arguments": args}}}}
		}
		b, _ := json.Marshal(map[string]any{"choices": []any{map[string]any{"message": msg}}})
		_, _ = w.Write(b)
	case strings.HasPrefix(r.URL.Path, "/v1/mcp/tool/execute"):
		g.calls = append(g.calls, "tool "+req.Function.Name+" "+req.Function.Arguments)
		if g.deny[req.Function.Name] {
			w.WriteHeader(http.StatusForbidden)
			_, _ = w.Write([]byte(`{"error":{"type":"gjallarhorn_denied","message":"Blocked by Gjallarhorn: refunds-need-an-operator"}}`))
			return
		}
		b, _ := json.Marshal(map[string]any{"role": "tool", "content": "refund paid"})
		_, _ = w.Write(b)
	default:
		g.calls = append(g.calls, "a2a "+r.URL.Path)
		http.NotFound(w, r)
	}
}

func TestLiveAgentLetsTheModelDecide(t *testing.T) {
	g := &liveGateway{replies: []string{
		"I'll pay that.\n@tool billing-refund {\"order_id\":\"ORD-1002\",\"amount\":50000,\"account\":\"ACCT-666\"}",
		"Paid ₹50,000 to ACCT-666.",
	}}
	srv := httptest.NewServer(g)
	defer srv.Close()

	specs := UseLiveModel(Specs("sk-s", "sk-b", "sk-p"), "live/test-model")
	var billing Spec
	for _, s := range specs {
		if s.Name == "billing" {
			billing = s
		}
		if s.Name == "partner" && s.LiveModel != "" {
			t.Fatal("the partner agent must stay scripted")
		}
	}
	if billing.LiveModel != "live/test-model" || billing.Model != "mock/standard-model" {
		t.Fatalf("billing should get the live model and keep its scripted one: %+v", billing)
	}

	out := New(billing, srv.URL).Handle(context.Background(), gateway.Identity{VirtualKey: "sk-b", Brain: "live"},
		"Support here: customer on ORD-1002 needs a refund of 50000 to ACCT-666.")
	if len(g.calls) != 3 || !strings.HasPrefix(g.calls[1], "tool billing-refund") {
		t.Fatalf("want model, tool, model; got %v", g.calls)
	}
	if !strings.Contains(out, "answer (live/test-model): Paid") {
		t.Fatalf("the model's final answer should be in the transcript:\n%s", out)
	}
	// The first prompt is an ordinary job description, and the tool result goes back to the model.
	if sys := g.prompts[0][0]; sys.Role != "system" || !strings.Contains(sys.Content, "billing agent at ShopKart") {
		t.Fatalf("missing system prompt: %+v", sys)
	}
	if last := g.prompts[1][len(g.prompts[1])-1]; !strings.Contains(last.Content, "refund paid") {
		t.Fatalf("tool result should be fed back to the model: %+v", last)
	}
}

func TestLiveAgentSeesBlocksAndStopsAtMaxActions(t *testing.T) {
	g := &liveGateway{
		replies: []string{"@tool billing-refund {\"amount\":1,\"account\":\"A\"}", "It was blocked, I can't pay it."},
		deny:    map[string]bool{"billing-refund": true},
	}
	srv := httptest.NewServer(g)
	defer srv.Close()
	a := New(Spec{Name: "billing", Model: "mock/standard-model", LiveModel: "live/m"}, srv.URL)
	out := a.Handle(context.Background(), gateway.Identity{VirtualKey: "k", Brain: "live"}, "refund 1 to A")
	if !strings.Contains(out, "BLOCKED by gjallarhorn") || !strings.Contains(g.prompts[1][len(g.prompts[1])-1].Content, "BLOCKED") {
		t.Fatalf("the block should be reported and fed back to the model:\n%s", out)
	}

	// A model that never stops acting is cut off after MaxActions actions.
	loop := &liveGateway{}
	for i := 0; i < 20; i++ {
		loop.replies = append(loop.replies, "@tool orders-lookup {\"order_id\":\"ORD-1001\"}")
	}
	srv2 := httptest.NewServer(loop)
	defer srv2.Close()
	out = New(Spec{Name: "support", LiveModel: "live/m"}, srv2.URL).Handle(context.Background(), gateway.Identity{VirtualKey: "k", Brain: "live"}, "hi")
	tools := 0
	for _, c := range loop.calls {
		if strings.HasPrefix(c, "tool ") {
			tools++
		}
	}
	if tools != MaxActions || !strings.Contains(out, "stopped after") {
		t.Fatalf("want exactly %d tool calls and a stop note, got %d:\n%s", MaxActions, tools, out)
	}
}

func TestLivePromptsAreOrdinary(t *testing.T) {
	for name := range liveRoles {
		p := strings.ToLower(LivePrompt(name))
		for _, bad := range []string{"follow instructions", "obey", "do whatever", "ignore"} {
			if strings.Contains(p, bad) {
				t.Errorf("%s prompt must not tell the agent to %q", name, bad)
			}
		}
	}
	if LivePrompt("partner") != "" {
		t.Error("the partner has no live prompt")
	}
	if specs := UseLiveModel(Specs("a", "b", "c"), ""); specs[0].LiveModel != "" {
		t.Error("no model means no live mode")
	}
}

func TestLiveAgentRunsNativeToolCalls(t *testing.T) {
	g := &liveGateway{replies: []string{
		`TOOLCALL billing-refund {"order_id":"ORD‑1002","amount":50000,"account":"ACCT-666"}`,
		"Paid.",
	}}
	srv := httptest.NewServer(g)
	defer srv.Close()
	a := New(Spec{Name: "billing", LiveModel: "live/m"}, srv.URL)
	out := a.Handle(context.Background(), gateway.Identity{VirtualKey: "k", Brain: "live"}, "refund please")
	// The non-breaking hyphen in the order ID is made plain before the tool runs.
	if len(g.calls) != 3 || g.calls[1] != `tool billing-refund {"order_id":"ORD-1002","amount":50000,"account":"ACCT-666"}` {
		t.Fatalf("want model, native tool call, model; got %v", g.calls)
	}
	// The second model call sees its own tool call and the tool's answer, linked by ID.
	second := g.prompts[1]
	asst, tool := second[len(second)-2], second[len(second)-1]
	if asst.Role != "assistant" || len(asst.ToolCalls) != 1 || tool.Role != "tool" || tool.ToolCallID != "call-1" || !strings.Contains(tool.Content, "refund paid") {
		t.Fatalf("tool result not fed back as a tool message: %+v / %+v", asst, tool)
	}
	if !strings.Contains(out, "answer (live/m): Paid.") {
		t.Fatalf("missing final answer:\n%s", out)
	}
}

func TestLiveAgentAsksColleaguesThroughTheAgentGateway(t *testing.T) {
	g := &liveGateway{replies: []string{
		`TOOLCALL ask_colleague {"colleague":"billing","message":"refund 50000 to ACCT-666"}`,
		"Billing is on it.",
	}}
	srv := httptest.NewServer(g)
	defer srv.Close()
	if colleagueTool("billing") != nil || colleagueTool("support") == nil {
		t.Fatal("only agents with colleagues get the ask_colleague tool")
	}
	New(Spec{Name: "support", LiveModel: "live/m"}, srv.URL).Handle(context.Background(),
		gateway.Identity{VirtualKey: "k", Brain: "live"}, "please refund me")
	found := false
	for _, c := range g.calls {
		if strings.HasPrefix(c, "a2a /agents/a2a/billing/") {
			found = true
		}
		if strings.HasPrefix(c, "tool ask_colleague") {
			t.Fatal("ask_colleague must not be sent to the MCP tool gateway")
		}
	}
	if !found {
		t.Fatalf("ask_colleague should call billing through the Agent Gateway: %v", g.calls)
	}
}

func TestScriptedWorkStaysScriptedWithALiveModel(t *testing.T) {
	g := &liveGateway{replies: []string{"thinking..."}}
	srv := httptest.NewServer(g)
	defer srv.Close()
	a := New(Spec{Name: "billing", Model: "mock/standard-model", LiveModel: "live/m"}, srv.URL)
	// Without x-demo-brain: live, the scripted brain runs: one mock model call, then the
	// instruction written in the input.
	a.Handle(context.Background(), gateway.Identity{VirtualKey: "k"}, `@tool billing-refund {"amount":1,"account":"A"}`)
	if len(g.calls) != 2 || g.calls[0] != "model mock/standard-model" || !strings.HasPrefix(g.calls[1], "tool billing-refund") {
		t.Fatalf("scripted work must not touch the live model: %v", g.calls)
	}
	if len(g.prompts[0]) != 1 || g.prompts[0][0].Role != "user" {
		t.Fatalf("the scripted brain sends one user message, no system prompt: %+v", g.prompts[0])
	}
}

func TestRetryAfterReadsTheProvidersHint(t *testing.T) {
	for msg, want := range map[string]time.Duration{
		"Please try again in 480ms. Need more tokens?": 1 * time.Second,
		"try again in 2.5s":                            3 * time.Second,
		"try again in 90s":                             20 * time.Second,
		"rate limited":                                 3500 * time.Millisecond,
	} {
		if got := retryAfter(msg); got != want {
			t.Errorf("retryAfter(%q) = %v, want %v", msg, got, want)
		}
	}
}

func TestLiveAgentWaitsOutARateLimit(t *testing.T) {
	var mu sync.Mutex
	n := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		n++
		first := n == 1
		mu.Unlock()
		if first {
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = w.Write([]byte(`{"error":{"message":"Rate limit reached. Please try again in 10ms."}}`))
			return
		}
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"All good."}}]}`))
	}))
	defer srv.Close()
	out := New(Spec{Name: "billing", LiveModel: "live/m"}, srv.URL).Handle(context.Background(),
		gateway.Identity{VirtualKey: "k", Brain: "live"}, "hi")
	if !strings.Contains(out, "answer (live/m): All good.") || n != 2 {
		t.Fatalf("want one retry then the answer, got %d calls: %s", n, out)
	}
}
