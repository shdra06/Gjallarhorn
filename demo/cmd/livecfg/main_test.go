package main

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

func TestApplyToTheDemoConfig(t *testing.T) {
	data, err := os.ReadFile("../../../deploy/demo/config.json")
	if err != nil {
		t.Fatal(err)
	}
	out, err := Apply(data, "openai/gpt-oss-120b", "https://api.groq.com/openai/v1/")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(out), "gsk_") {
		t.Fatal("no key value may end up in the config")
	}
	var cfg struct {
		Providers map[string]struct {
			Network struct {
				BaseURL string `json:"base_url"`
			} `json:"network_config"`
			Keys []struct {
				Value string `json:"value"`
			} `json:"keys"`
		} `json:"providers"`
		Governance struct {
			VirtualKeys []struct {
				ID              string `json:"id"`
				ProviderConfigs []struct {
					Provider string `json:"provider"`
				} `json:"provider_configs"`
			} `json:"virtual_keys"`
		} `json:"governance"`
		Plugins []struct {
			Name   string `json:"name"`
			Config struct {
				Copilot struct {
					Model string `json:"model"`
				} `json:"copilot"`
			} `json:"config"`
		} `json:"plugins"`
	}
	if err := json.Unmarshal(out, &cfg); err != nil {
		t.Fatal(err)
	}
	live, ok := cfg.Providers["live"]
	if !ok || live.Network.BaseURL != "https://api.groq.com/openai/v1" || len(live.Keys) != 1 || live.Keys[0].Value != "env.GJ_LIVE_API_KEY" {
		t.Fatalf("live provider: %+v", live)
	}
	if _, ok := cfg.Providers["mock"]; !ok {
		t.Fatal("the mock provider must stay")
	}
	for _, vk := range cfg.Governance.VirtualKeys {
		n := 0
		for _, pc := range vk.ProviderConfigs {
			if pc.Provider == "live" {
				n++
			}
		}
		want := 1
		if vk.ID == "vk-partner" {
			want = 0
		}
		if n != want {
			t.Errorf("%s has %d live provider configs, want %d", vk.ID, n, want)
		}
	}
	if m := cfg.Plugins[0].Config.Copilot.Model; m != "live/openai/gpt-oss-120b" {
		t.Fatalf("co-pilot model = %q", m)
	}

	// Applying twice changes nothing.
	again, err := Apply(out, "openai/gpt-oss-120b", "https://api.groq.com/openai/v1")
	if err != nil || string(again) != string(out) {
		t.Fatalf("Apply is not idempotent: %v", err)
	}
}

func TestApplyRejectsBadInput(t *testing.T) {
	for _, c := range []struct{ data, model, url string }{
		{`{"plugins":[]}`, "m", "https://x"},
		{`not json`, "m", "https://x"},
		{`{"plugins":[{"name":"gjallarhorn"}]}`, "", "https://x"},
		{`{"plugins":[{"name":"gjallarhorn"}]}`, "m", "ftp://x"},
	} {
		if _, err := Apply([]byte(c.data), c.model, c.url); err == nil {
			t.Errorf("Apply(%q, %q, %q) should fail", c.data, c.model, c.url)
		}
	}
}
