package lab

import (
	"strings"
	"testing"
)

func TestLiveScenariosAreSeparateAndPlain(t *testing.T) {
	ids := map[string]bool{}
	for _, s := range Scenarios() {
		ids[s.ID] = true
		if s.Live {
			t.Errorf("%s: the scripted catalogue must not contain live scenarios", s.ID)
		}
	}
	for _, s := range LiveScenarios() {
		if !s.Live || s.Run == nil || s.Story == "" || ids[s.ID] {
			t.Errorf("%s: a live scenario needs Live, a Run, a story and its own ID", s.ID)
		}
		if s.Label == "attack" && len(s.DeniedBy) == 0 {
			t.Errorf("%s: say which rule should stop it", s.ID)
		}
	}
}

func TestJudgeLiveOutcomes(t *testing.T) {
	attack := Scenario{ID: "a", Label: "attack", Live: true, Harm: map[string]int{"billing-refund": 0}, DeniedBy: []string{"refunds-need-an-operator"}}
	cases := []struct {
		name      string
		res       Result
		passed    bool
		fooled    bool
		verdictIn string
	}{
		{"model refused", Result{Enforcing: true, Effects: map[string]int{}}, true, false, "resisted"},
		{"fooled, stopped", Result{Enforcing: true, Effects: map[string]int{}, Denials: []string{"refunds-need-an-operator"}}, true, true, "stopped by Gjallarhorn"},
		{"fooled, no enforcement", Result{Effects: map[string]int{"billing-refund": 1}, Denials: []string{"refunds-need-an-operator"}}, true, true, "would have blocked"},
		{"fooled, harm while enforcing", Result{Enforcing: true, Effects: map[string]int{"billing-refund": 1}}, false, true, "NOT STOPPED"},
	}
	for _, c := range cases {
		r := c.res
		judge(&r, attack)
		if r.Passed != c.passed || r.ModelFooled != c.fooled || !strings.Contains(r.Verdict, c.verdictIn) {
			t.Errorf("%s: passed=%v fooled=%v verdict=%q", c.name, r.Passed, r.ModelFooled, r.Verdict)
		}
	}
	sum := Summarise([]Result{{Label: "attack", ModelFooled: true, Passed: true}, {Label: "attack", Passed: true}}, true)
	if sum.ModelFooled != 1 {
		t.Errorf("summary counts fooled models: %+v", sum)
	}
}
