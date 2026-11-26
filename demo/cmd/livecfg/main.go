// Command livecfg switches the demo's Bifrost config to Real AI mode: it adds a "live" provider
// (any OpenAI-compatible API, Groq by default), lets the demo's virtual keys use it, and points
// Gjallarhorn's AI co-pilot at it. The agents are switched separately (demoworld -live-model).
//
// The API key is never written to the config: the provider key is the reference
// "env.GJ_LIVE_API_KEY", which Bifrost reads from the environment at start-up.
//
//	livecfg -config /app/data/config.json -model openai/gpt-oss-120b \
//	        -base-url https://api.groq.com/openai/v1
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"os"
	"strings"
)

// Provider is the provider name the live model is registered under in Bifrost. Its models are
// called "live/<model>".
const Provider = "live"

func main() {
	path := flag.String("config", "/app/data/config.json", "Bifrost config file to update in place")
	model := flag.String("model", envOr("GJ_LIVE_MODEL", "openai/gpt-oss-120b"), "model ID at the provider")
	baseURL := flag.String("base-url", envOr("GJ_LIVE_BASE_URL", "https://api.groq.com/openai/v1"),
		"OpenAI-compatible base URL, up to but not including /chat/completions")
	flag.Parse()

	if os.Getenv("GJ_LIVE_API_KEY") == "" {
		log.Fatal("livecfg: GJ_LIVE_API_KEY is not set")
	}
	data, err := os.ReadFile(*path)
	if err != nil {
		log.Fatal(err)
	}
	out, err := Apply(data, *model, *baseURL)
	if err != nil {
		log.Fatalf("livecfg: %v", err)
	}
	if err := os.WriteFile(*path, out, 0o644); err != nil {
		log.Fatal(err)
	}
	fmt.Printf("Real AI mode: model %s/%s at %s\n", Provider, *model, *baseURL)
}

// Apply returns the config with the live provider added. It is idempotent.
func Apply(data []byte, model, baseURL string) ([]byte, error) {
	model = strings.TrimSpace(model)
	baseURL = strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if model == "" || !strings.HasPrefix(baseURL, "http") {
		return nil, fmt.Errorf("need a model and an http(s) base URL, got %q and %q", model, baseURL)
	}
	var cfg map[string]any
	if err := json.Unmarshal(data, &cfg); err != nil {
		return nil, fmt.Errorf("config is not JSON: %w", err)
	}

	providers := obj(cfg, "providers")
	providers[Provider] = map[string]any{
		"custom_provider_config": map[string]any{
			"base_provider_type": "openai",
			"allowed_requests":   map[string]any{"chat_completion": true, "chat_completion_stream": true},
			"request_path_overrides": map[string]any{
				"chat_completion":        "/chat/completions",
				"chat_completion_stream": "/chat/completions",
			},
		},
		"network_config": map[string]any{"base_url": baseURL},
		"keys": []any{map[string]any{
			"name": "live-key", "value": "env.GJ_LIVE_API_KEY", "models": []any{"*"}, "weight": 1.0,
		}},
	}

	// Every demo key except the untrusted partner may call the live model.
	gov := obj(cfg, "governance")
	vks, _ := gov["virtual_keys"].([]any)
	for _, v := range vks {
		vk, ok := v.(map[string]any)
		if !ok || vk["id"] == "vk-partner" {
			continue
		}
		pcs, _ := vk["provider_configs"].([]any)
		has := false
		for _, p := range pcs {
			if pc, ok := p.(map[string]any); ok && pc["provider"] == Provider {
				has = true
			}
		}
		if !has {
			vk["provider_configs"] = append(pcs, map[string]any{
				"provider": Provider, "allowed_models": []any{"*"}, "key_ids": []any{"*"},
			})
		}
	}

	// The co-pilot explains incidents and drafts rules with the live model.
	found := false
	plugins, _ := cfg["plugins"].([]any)
	for _, p := range plugins {
		pl, ok := p.(map[string]any)
		if !ok || pl["name"] != "gjallarhorn" {
			continue
		}
		copilot := obj(obj(pl, "config"), "copilot")
		copilot["model"] = Provider + "/" + model
		found = true
	}
	if !found {
		return nil, fmt.Errorf("no gjallarhorn plugin in the config")
	}
	return json.MarshalIndent(cfg, "", "  ")
}

// obj returns m[key] as an object, creating it if missing.
func obj(m map[string]any, key string) map[string]any {
	if v, ok := m[key].(map[string]any); ok {
		return v
	}
	v := map[string]any{}
	m[key] = v
	return v
}

func envOr(k, d string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return d
}
